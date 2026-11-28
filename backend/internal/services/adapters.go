package services

import (
	"context"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services/providers"
)

// ResolveAdapter returns the provider adapter for a provider record.
func ResolveAdapter(p *database.Provider) providers.ProviderInterface {
	return providers.GetAdapter(p)
}

// ResolveCredential returns the usable upstream secret for a key: an OAuth
// access token for subscription providers (codex / grok-build / xai bundles),
// or the decrypted static key otherwise.
func ResolveCredential(ctx context.Context, db *gorm.DB, provider *database.Provider, key *database.ApiKey, secretKey string) (string, error) {
	// A resolution can refresh the bundle, i.e. reach the auth endpoint on the
	// gateway's own behalf: stamp the attribution so that call is logged with the
	// provider and key it belongs to.
	//
	// The refresh must outlive the client request that happened to trigger it: a
	// cancelled call would abandon a rotation the upstream has already applied,
	// leaving the stored bundle unusable. Keep the context values, drop the
	// cancellation.
	ctx = WithInternalScope(context.WithoutCancel(ctx), provider.ID, provider.Name, key.ID, "")
	switch provider.Type {
	case "codex":
		return CodexResolveAccessToken(ctx, db, key, secretKey, false)
	case "grok-build", "xai":
		return XAIResolveAccessToken(ctx, db, key, secretKey, false)
	default:
		return cryptoutil.DecryptSecret(key.KeyCiphertext, secretKey)
	}
}
