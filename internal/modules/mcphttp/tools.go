package mcphttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type object = map[string]any

type tool struct {
	name, description string
	// scopes names what the API key needs, shown when Rechvix refuses the call.
	scopes   string
	write    bool
	props    object
	required []string
	run      func(ctx context.Context, c *client, a args) (string, error)
}

func (t tool) definition() *mcp.Tool {
	additive := false
	return &mcp.Tool{
		Name:        t.name,
		Description: t.description,
		InputSchema: object{"type": "object", "properties": t.props, "required": t.required},
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: !t.write, DestructiveHint: &additive},
	}
}

func (t tool) handler(c *client) mcp.ToolHandler {
	return func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		a := args{}
		var err error
		if len(req.Params.Arguments) > 0 {
			err = json.Unmarshal(req.Params.Arguments, &a)
		}
		for _, name := range t.required {
			if err == nil && a[name] == nil {
				err = fmt.Errorf("%s is required", name)
			}
		}
		var out string
		if err == nil {
			out, err = t.run(ctx, c, a)
		}
		if err != nil {
			msg := err.Error()
			var apiErr *apiError
			if errors.As(err, &apiErr) && apiErr.status == http.StatusForbidden {
				msg += "\nThis tool needs an API key with these scopes: " + t.scopes + " (and a user allowed to do it)."
			}
			return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: msg}}}, nil
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: out}}}, nil
	}
}

type args map[string]any

// text returns a string argument; numbers are accepted because models often send amounts unquoted.
func (a args) text(name string) string {
	switch v := a[name].(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		b, _ := json.Marshal(v)
		return string(b)
	}
	return ""
}

func (a args) flag(name string) bool { v, _ := a[name].(bool); return v }

func str(desc string) object { return object{"type": "string", "description": desc} }
func boolean(desc string) object {
	return object{"type": "boolean", "description": desc}
}

// reader is a GET tool: {name} in path is filled from the argument, other declared props become query parameters.
func reader(name, description, scopes, path string, required []string, props object) tool {
	if required == nil {
		required = []string{}
	}
	return tool{
		name: name, description: description, scopes: scopes, props: props, required: required,
		run: func(ctx context.Context, c *client, a args) (string, error) {
			p, query := path, url.Values{}
			for prop := range props {
				v := a.text(prop)
				switch {
				case v == "":
				case strings.Contains(p, "{"+prop+"}"):
					p = strings.ReplaceAll(p, "{"+prop+"}", url.PathEscape(v))
				default:
					query.Set(prop, v)
				}
			}
			if strings.Contains(p, "{") {
				return "", errors.New("id is required")
			}
			if len(query) > 0 {
				p += "?" + query.Encode()
			}
			raw, err := c.get(ctx, p, nil)
			return string(raw), err
		},
	}
}

func allTools() []tool {
	id := object{"id": str("id")}
	return append([]tool{
		reader("search_products", "Search or list products (q matches name, SKU or barcode).", "products:read", "/catalogue/products", nil,
			object{"q": str("search text"), "page": str("page number"), "limit": str("page size")}),
		reader("get_product", "One product by id.", "products:read", "/catalogue/products/{id}", []string{"id"}, id),
		reader("search_contacts", "Search or list customers and suppliers.", "customers:read", "/contacts/parties", nil, object{"q": str("search text")}),
		reader("get_contact", "One customer or supplier by id.", "customers:read", "/contacts/parties/{id}", []string{"id"}, id),
		reader("list_invoices", "Sales documents: invoices, quotations, orders.", "invoices:read", "/sales/documents", nil,
			object{"document_type": str("e.g. TAX_INVOICE, QUOTATION"), "status": str("DRAFT, FINALIZED or CANCELLED")}),
		reader("get_invoice", "One sales document with its lines and totals.", "invoices:read", "/sales/documents/{id}", []string{"id"}, id),
		reader("get_sales_summary", "Sales totals. Dates are YYYY-MM-DD.", "reports:read", "/reports/sales/summary", nil,
			object{"from": str("YYYY-MM-DD"), "to": str("YYYY-MM-DD"), "group_by": str("grouping")}),
		reader("get_receivables", "What customers owe, with ageing.", "reports:read", "/reports/accounting/receivables", nil, object{}),
		reader("get_stock_summary", "Stock valuation.", "reports:read", "/reports/inventory/valuation", nil, object{}),
	}, writeTools()...)
}
