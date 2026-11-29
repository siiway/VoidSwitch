package services

import (
	"context"

	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/database"
)

// ResurrectNodes probes every enabled-but-disabled egress node through its proxy
// and revives the ones that answer, recording a health sample either way.
//
// Without this the pool only ever drains: a node disabled by a transient failure
// stays disabled until an operator probes it by hand, and a deployment that
// relies on switching gradually runs out of exits.
func ResurrectNodes(ctx context.Context, db *gorm.DB, secretKey string) (revived int, err error) {
	if !GetBool("proxy_switching_enabled", true) {
		// An external proxy handles egress: there is no pool to resurrect.
		return 0, nil
	}
	var nodes []database.Node
	if err := db.Where("enabled = ? AND status = ?", true, string(constants.NodeStatusDisabled)).
		Order("id").Find(&nodes).Error; err != nil {
		return 0, err
	}

	for i := range nodes {
		if ctx.Err() != nil {
			return revived, ctx.Err()
		}
		n := &nodes[i]
		res := ProbeNode(ctx, db, n, secretKey)
		if res.OK {
			n.Status = string(constants.NodeStatusActive)
			n.FailedCount = 0
			n.DisabledReason = nil
			revived++
		} else {
			n.FailedCount++
			reason := "probe failed"
			if res.Error != nil {
				reason = TruncateRunes(*res.Error, 200)
			}
			n.DisabledReason = &reason
		}
		if err := SaveNodeProbe(db, n); err != nil {
			return revived, err
		}
	}
	return revived, nil
}
