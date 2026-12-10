//go:build integration

package integration

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"rechvix/internal/modules/whoami"
	"rechvix/internal/platform/permissions"
)

func TestWhoami_ReturnsOwnTenantOnly(t *testing.T) {
	ctx := context.Background()
	identitySvc, _ := newTestIdentityService(t)
	a := bootstrapTestTenant(t, ctx, identitySvc, "who-a-"+uuid.NewString()[:8]+"@example.com", "correct horse battery staple 42")
	b := bootstrapTestTenant(t, ctx, identitySvc, "who-b-"+uuid.NewString()[:8]+"@example.com", "correct horse battery staple 42")
	svc := whoami.NewService(sharedPool, permissions.NewChecker(permissions.NewPGStore(sharedPool), sharedPool))

	me, err := svc.Get(ctx, permissions.Principal{UserID: a.OwnerUserID, OrganisationID: a.OrganisationID}, false)
	if err != nil {
		t.Fatal(err)
	}
	if me.OrganisationID != a.OrganisationID || len(me.Companies) == 0 || len(me.Permissions) == 0 || me.AuthMethod != "session" {
		t.Fatalf("unexpected profile: %+v", me)
	}
	for _, c := range me.Companies {
		if c.ID == uuid.Nil {
			t.Fatal("company without id")
		}
	}
	// A user id from another tenant must not resolve under this tenant's scope.
	if _, err := svc.Get(ctx, permissions.Principal{UserID: b.OwnerUserID, OrganisationID: a.OrganisationID}, false); err == nil {
		t.Fatal("a user from another organisation must not be readable")
	}
}
