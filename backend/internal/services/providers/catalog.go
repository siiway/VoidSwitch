package providers

// CatalogDiscoverer is an optional hook a provider adapter implements when its
// discovery endpoint cannot be derived from the generic base-URL + "/models"
// rule. It returns the absolute models endpoint for a given credential (e.g.
// Cloudflare substitutes the account id embedded in the key).
//
// The catalog sync engine falls back to the adapter's ModelsURL() when an
// adapter does not implement this interface.
type CatalogDiscoverer interface {
	CatalogEndpoint(apiKey string) (string, error)
}
