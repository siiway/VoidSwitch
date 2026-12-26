package handlers

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

type nodeView struct {
	ID             int        `json:"id"`
	URL            string     `json:"url"`
	Type           string     `json:"type"`
	LocalAddress   *string    `json:"local_address"`
	Enabled        bool       `json:"enabled"`
	Status         string     `json:"status"`
	FailedCount    int        `json:"failed_count"`
	Weight         int        `json:"weight"`
	LatencyMs      *float64   `json:"latency_ms"`
	LatencyEWMA    *float64   `json:"latency_ewma"`
	Note           *string    `json:"note"`
	DisabledReason *string    `json:"disabled_reason"`
	LastUsedAt     *time.Time `json:"last_used_at"`
	LastCheckedAt  *time.Time `json:"last_checked_at"`
	CreatedAt      time.Time  `json:"created_at"`
	TokenPreview   *string    `json:"token_preview"`
}

// nodeTokenPreview shows an agent token's shape to owners and only that one
// exists to everyone else.
func (a *App) nodeTokenPreview(n *database.Node, owner bool) *string {
	if n.TokenCiphertext == nil || *n.TokenCiphertext == "" {
		return nil
	}
	preview := "•••"
	if owner {
		preview = "***"
		if plain, err := cryptoutil.DecryptSecret(*n.TokenCiphertext, a.Cfg.Server.SecretKey); err == nil {
			if len(plain) >= 24 {
				preview = plain[:6] + "…" + plain[len(plain)-4:]
			}
		}
	}
	return &preview
}

func (a *App) buildNodeView(n *database.Node, owner bool) nodeView {
	return nodeView{
		ID: n.ID, URL: n.URL, Type: n.Type, LocalAddress: n.LocalAddress,
		Enabled: n.Enabled, Status: n.Status, FailedCount: n.FailedCount,
		Weight: n.Weight, LatencyMs: n.LatencyMs, LatencyEWMA: n.LatencyEWMA,
		Note: n.Note, DisabledReason: n.DisabledReason, LastUsedAt: n.LastUsedAt,
		LastCheckedAt: n.LastCheckedAt, CreatedAt: n.CreatedAt, TokenPreview: a.nodeTokenPreview(n, owner),
	}
}

type nodeGroupMemberView struct {
	NodeID          int      `json:"node_id"`
	Weight          int      `json:"weight"`
	Pinned          bool     `json:"pinned"`
	NodeURL         *string  `json:"node_url"`
	NodeNote        *string  `json:"node_note"`
	NodeStatus      *string  `json:"node_status"`
	NodeLatencyMs   *float64 `json:"node_latency_ms"`
	NodeLatencyEWMA *float64 `json:"node_latency_ewma"`
	Rank            *int     `json:"rank"`
}

type nodeGroupView struct {
	ID                   int                   `json:"id"`
	Slug                 *string               `json:"slug"`
	Name                 string                `json:"name"`
	Description          *string               `json:"description"`
	ProbeURL             *string               `json:"probe_url"`
	ProbeIntervalSeconds int                   `json:"probe_interval_seconds"`
	IsSystem             bool                  `json:"is_system"`
	MemberCount          int                   `json:"member_count"`
	Members              []nodeGroupMemberView `json:"members"`
	CreatedAt            time.Time             `json:"created_at"`
	UpdatedAt            time.Time             `json:"updated_at"`
}

// buildNodeGroupView lists a group's members in the order the dispatcher tries
// them (pinned first, then by quality score), with that order as each rank.
func (a *App) buildNodeGroupView(g *database.NodeGroup) nodeGroupView {
	out := a.nodeGroupMembers(g.ID)
	return nodeGroupView{
		ID: g.ID, Slug: g.Slug, Name: g.Name, Description: g.Description,
		ProbeURL: g.ProbeURL, ProbeIntervalSeconds: g.ProbeIntervalSeconds,
		IsSystem: g.IsSystem, MemberCount: len(out), Members: out,
		CreatedAt: g.CreatedAt, UpdatedAt: g.UpdatedAt,
	}
}

func (a *App) nodeGroupMembers(groupID int) []nodeGroupMemberView {
	var rows []database.NodeGroupMember
	a.GDB.Where("group_id = ?", groupID).Order("id").Find(&rows)
	byNode := make(map[int]database.NodeGroupMember, len(rows))
	ids := make([]int, 0, len(rows))
	pinned := map[int]bool{}
	for _, m := range rows {
		byNode[m.NodeID] = m
		ids = append(ids, m.NodeID)
		pinned[m.NodeID] = m.Pinned
	}
	var nodes []database.Node
	if len(ids) > 0 {
		a.GDB.Where("id IN ?", ids).Order("id").Find(&nodes)
	}
	services.RankNodes(nodes, pinned)

	out := make([]nodeGroupMemberView, 0, len(nodes))
	for i := range nodes {
		n, m := &nodes[i], byNode[nodes[i].ID]
		url, status, rank := n.URL, n.Status, i
		if url == "" {
			url = "(direct)"
		}
		if !n.Enabled {
			status = string(constants.NodeStatusDisabled)
		}
		out = append(out, nodeGroupMemberView{
			NodeID: n.ID, Weight: m.Weight, Pinned: m.Pinned,
			NodeURL: &url, NodeNote: n.Note, NodeStatus: &status,
			NodeLatencyMs: n.LatencyMs, NodeLatencyEWMA: n.LatencyEWMA, Rank: &rank,
		})
	}
	return out
}

// ---- nodes ----------------------------------------------------------------

func (a *App) nodesList(c *gin.Context) {
	owner := core.GetUser(c).IsOwner()
	var rows []database.Node
	if err := a.GDB.Order("id").Find(&rows).Error; err != nil {
		a.internal(c, err)
		return
	}
	out := make([]nodeView, 0, len(rows))
	for i := range rows {
		out = append(out, a.buildNodeView(&rows[i], owner))
	}
	c.JSON(http.StatusOK, out)
}

type nodeInput struct {
	URL          string
	LocalAddress *string
	Note         *string
	Weight       *int
	Token        string
}

// parseNodeURL reads one node line: `<url> [# comment]`. The URL is one of
// direct, http(s)://, socks5:// or http(s)+agent://host?token. It returns the
// URL to store (empty for direct), the node type, the agent token and the
// comment.
func parseNodeURL(raw string) (nodeURL, nodeType, token, comment string, err error) {
	line, comment, _ := strings.Cut(raw, "#")
	line, comment = strings.TrimSpace(line), strings.TrimSpace(comment)
	lower := strings.ToLower(line)
	switch {
	case lower == "direct" || lower == "direct://":
		return "", string(constants.NodeTypeDirect), "", comment, nil
	case strings.HasPrefix(lower, "http+agent://") || strings.HasPrefix(lower, "https+agent://"):
		base, tok, _ := strings.Cut(line, "?")
		return strings.TrimSpace(base), string(constants.NodeTypeAgent), strings.TrimSpace(tok), comment, nil
	case strings.HasPrefix(lower, "socks5://"):
		return line, string(constants.NodeTypeSocks5), "", comment, nil
	case strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://"):
		return line, string(constants.NodeTypeHTTP), "", comment, nil
	}
	return "", "", "", "", fmt.Errorf("Unrecognised node URL: %q", line)
}

func decodeNodeInputs(rawBody map[string]any) []nodeInput {
	var inputs []nodeInput
	batchNote, _ := rawBody["note"].(string)
	one := func(m map[string]any) nodeInput {
		in := nodeInput{}
		in.URL, _ = m["url"].(string)
		in.Token, _ = m["token"].(string)
		if s, ok := m["local_address"].(string); ok {
			in.LocalAddress = &s
		}
		if s, ok := m["note"].(string); ok {
			in.Note = &s
		}
		if f, ok := m["weight"].(float64); ok {
			w := int(f)
			in.Weight = &w
		}
		return in
	}
	if arr, ok := rawBody["urls"].([]any); ok {
		for _, x := range arr {
			if s, ok := x.(string); ok && strings.TrimSpace(s) != "" {
				in := nodeInput{URL: s}
				if batchNote != "" {
					in.Note = &batchNote
				}
				inputs = append(inputs, in)
			}
		}
	} else if arr, ok := rawBody["nodes"].([]any); ok {
		for _, x := range arr {
			if m, ok := x.(map[string]any); ok {
				inputs = append(inputs, one(m))
			}
		}
	} else if _, ok := rawBody["url"].(string); ok {
		inputs = append(inputs, one(rawBody))
	}
	return inputs
}

func (a *App) nodesCreate(c *gin.Context) {
	uv := core.GetUser(c)

	var rawBody map[string]any
	_ = c.ShouldBindJSON(&rawBody)
	inputs := decodeNodeInputs(rawBody)
	if len(inputs) == 0 {
		a.fail(c, http.StatusUnprocessableEntity, "at least one node url is required.")
		return
	}

	var existingURLs []string
	a.GDB.Model(&database.Node{}).Pluck("url", &existingURLs)
	seen := make(map[string]bool, len(existingURLs)+len(inputs))
	for _, u := range existingURLs {
		seen[u] = true
	}

	var fresh []database.Node
	for i := range inputs {
		in := &inputs[i]
		if strings.TrimSpace(in.URL) == "" {
			a.fail(c, http.StatusUnprocessableEntity, "node url is required.")
			return
		}
		nodeURL, nodeType, token, comment, err := parseNodeURL(in.URL)
		if err != nil {
			a.fail(c, http.StatusUnprocessableEntity, err.Error())
			return
		}
		if seen[nodeURL] {
			continue
		}
		seen[nodeURL] = true
		weight := 1
		if in.Weight != nil {
			weight = max(*in.Weight, 0)
		}
		if token == "" {
			token = in.Token
		}
		note := in.Note
		if comment != "" {
			comment = services.TruncateRunes(comment, 255)
			note = &comment
		}
		n := database.Node{
			URL: nodeURL, Type: nodeType, LocalAddress: in.LocalAddress, Note: note,
			Enabled: true, Status: string(constants.NodeStatusActive), Weight: weight,
		}
		if token != "" {
			ct, err := cryptoutil.EncryptSecret(token, a.Cfg.Server.SecretKey)
			if err != nil {
				a.internal(c, err)
				return
			}
			n.TokenCiphertext = &ct
		}
		fresh = append(fresh, n)
	}
	if len(fresh) == 0 {
		a.fail(c, http.StatusBadRequest, "No new nodes to add.")
		return
	}
	if err := a.GDB.Create(&fresh).Error; err != nil {
		a.internal(c, err)
		return
	}

	owner := uv.IsOwner()
	out := make([]nodeView, 0, len(fresh))
	types := make([]string, 0, len(fresh))
	for i := range fresh {
		out = append(out, a.buildNodeView(&fresh[i], owner))
		types = append(types, fresh[i].Type)
	}
	sub, name := uv.User.Sub, services.BuildUserView(uv.User).Username
	_ = a.audit(c, core.AuditInput{
		Action: "node.create", ActorSub: &sub, ActorName: name, Scope: core.AuditScopeAdmin,
		TargetType: strPtr("node"), Detail: map[string]any{"count": len(out), "types": types},
		IP: strPtr(clientIP(c)),
	})
	c.JSON(http.StatusCreated, out)
}

type nodePatch struct {
	Enabled      *bool   `json:"enabled"`
	Status       *string `json:"status"`
	LocalAddress *string `json:"local_address"`
	Note         *string `json:"note"`
	Weight       *int    `json:"weight"`
	Type         *string `json:"type"`
	URL          *string `json:"url"`
	Token        *string `json:"token"`
}

func (a *App) nodesUpdate(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	var n database.Node
	if err := a.GDB.First(&n, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Node not found.")
		return
	}
	var in nodePatch
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	if in.URL != nil && strings.TrimSpace(*in.URL) != n.URL {
		u := strings.TrimSpace(*in.URL)
		var clash int64
		a.GDB.Model(&database.Node{}).Where("url = ? AND id <> ?", u, n.ID).Count(&clash)
		if clash > 0 {
			a.fail(c, http.StatusConflict, "Node url already exists.")
			return
		}
		n.URL = u
	}
	if in.Type != nil {
		switch *in.Type {
		case string(constants.NodeTypeDirect), string(constants.NodeTypeHTTP),
			string(constants.NodeTypeSocks5), string(constants.NodeTypeAgent):
			n.Type = *in.Type
		default:
			a.fail(c, http.StatusUnprocessableEntity, "type must be one of direct, http, socks5, agent.")
			return
		}
	}
	if in.Token != nil && *in.Token != "" {
		ct, err := cryptoutil.EncryptSecret(*in.Token, a.Cfg.Server.SecretKey)
		if err != nil {
			a.internal(c, err)
			return
		}
		n.TokenCiphertext = &ct
	}
	if in.LocalAddress != nil {
		v := *in.LocalAddress
		n.LocalAddress = &v
	}
	if in.Note != nil {
		v := *in.Note
		n.Note = &v
	}
	if in.Weight != nil {
		n.Weight = max(*in.Weight, 0)
	}
	revive := (in.Enabled != nil && *in.Enabled) ||
		(in.Status != nil && *in.Status == string(constants.NodeStatusActive))
	if in.Enabled != nil {
		n.Enabled = *in.Enabled
		if !n.Enabled {
			n.Status = string(constants.NodeStatusDisabled)
		}
	}
	if revive {
		n.Status = string(constants.NodeStatusActive)
		n.FailedCount = 0
		n.DisabledReason = nil
	}
	if err := a.GDB.Save(&n).Error; err != nil {
		a.internal(c, err)
		return
	}
	sub, name := uv.User.Sub, services.BuildUserView(uv.User).Username
	tid := strconv.Itoa(n.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "node.update", ActorSub: &sub, ActorName: name, Scope: core.AuditScopeAdmin,
		TargetType: strPtr("node"), TargetID: &tid, Detail: map[string]any{"url": n.URL},
		IP: strPtr(clientIP(c)),
	})
	c.JSON(http.StatusOK, a.buildNodeView(&n, uv.IsOwner()))
}

func (a *App) nodesDelete(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	var n database.Node
	if err := a.GDB.First(&n, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Node not found.")
		return
	}
	if err := a.GDB.Delete(&n).Error; err != nil {
		a.internal(c, err)
		return
	}
	sub, name := uv.User.Sub, services.BuildUserView(uv.User).Username
	tid := strconv.Itoa(id)
	_ = a.audit(c, core.AuditInput{
		Action: "node.delete", ActorSub: &sub, ActorName: name, Scope: core.AuditScopeAdmin,
		TargetType: strPtr("node"), TargetID: &tid, Detail: map[string]any{"url": n.URL},
	})
	c.Status(http.StatusNoContent)
}

// nodeProbeResponse is the node row plus what the probe observed, so the UI can
// say why a probe passed or failed instead of only that it ran.
type nodeProbeResponse struct {
	nodeView
	Probe services.NodeProbeResult `json:"probe"`
}

// nodesProbe probes through the node's own egress. A failed manual probe
// records the reason but leaves the node's status alone: one failed check is not
// the repeated failure that takes a node out of rotation. A passing probe
// restores a disabled node.
func (a *App) nodesProbe(c *gin.Context) {
	uv := core.GetUser(c)
	id, _ := strconv.Atoi(c.Param("id"))
	var n database.Node
	if err := a.GDB.First(&n, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Node not found.")
		return
	}

	res := services.ProbeNode(c.Request.Context(), a.GDB, &n, a.Cfg.Server.SecretKey)
	if res.OK {
		if n.Enabled {
			n.Status = string(constants.NodeStatusActive)
		}
		n.FailedCount = 0
		n.DisabledReason = nil
	} else if n.Status == string(constants.NodeStatusDisabled) {
		n.DisabledReason = res.Error
	}
	if err := services.SaveNodeProbe(a.GDB, &n); err != nil {
		a.internal(c, err)
		return
	}
	sub, name := uv.User.Sub, services.BuildUserView(uv.User).Username
	tid := strconv.Itoa(n.ID)
	_ = a.audit(c, core.AuditInput{
		Action: "node.probe", ActorSub: &sub, ActorName: name, Scope: core.AuditScopeAdmin,
		TargetType: strPtr("node"), TargetID: &tid,
		Detail: map[string]any{"ok": res.OK, "latency_ms": res.LatencyMs, "url": n.URL},
		IP:     strPtr(clientIP(c)),
	})
	c.JSON(http.StatusOK, nodeProbeResponse{nodeView: a.buildNodeView(&n, uv.IsOwner()), Probe: res})
}

// ---- node groups ----------------------------------------------------------

func (a *App) nodeGroupsList(c *gin.Context) {
	var rows []database.NodeGroup
	if err := a.GDB.Order("id").Find(&rows).Error; err != nil {
		a.internal(c, err)
		return
	}
	out := make([]nodeGroupView, 0, len(rows))
	for i := range rows {
		out = append(out, a.buildNodeGroupView(&rows[i]))
	}
	c.JSON(http.StatusOK, out)
}

type nodeGroupMemberInput struct {
	NodeID *int  `json:"node_id"`
	Weight *int  `json:"weight"`
	Pinned *bool `json:"pinned"`
}

type nodeGroupInput struct {
	Name                 *string                `json:"name"`
	Description          *string                `json:"description"`
	ProbeURL             *string                `json:"probe_url"`
	ProbeIntervalSeconds *int                   `json:"probe_interval_seconds"`
	Members              []nodeGroupMemberInput `json:"members"`
}

func (a *App) uniqueNodeGroupSlug(base string) string {
	slug := slugify(base)
	candidate := slug
	n := 2
	for {
		var count int64
		a.GDB.Model(&database.NodeGroup{}).Where("slug = ?", candidate).Count(&count)
		if count == 0 {
			return candidate
		}
		candidate = fmt.Sprintf("%s-%d", slug, n)
		n++
	}
}

// buildMemberRows validates a member list and turns it into rows for the group.
// An empty string error means the list is valid.
func (a *App) buildMemberRows(groupID int, in []nodeGroupMemberInput) ([]database.NodeGroupMember, string) {
	var wanted []int
	for i := range in {
		if in[i].NodeID == nil {
			return nil, "Each member must set node_id."
		}
		wanted = append(wanted, *in[i].NodeID)
	}
	found := map[int]bool{}
	if len(wanted) > 0 {
		var ids []int
		a.GDB.Model(&database.Node{}).Where("id IN ?", wanted).Pluck("id", &ids)
		for _, id := range ids {
			found[id] = true
		}
	}
	var missing []int
	for _, id := range wanted {
		if !found[id] {
			missing = append(missing, id)
		}
	}
	if len(missing) > 0 {
		return nil, fmt.Sprintf("Unknown node id(s): %v.", missing)
	}
	rows := make([]database.NodeGroupMember, 0, len(in))
	seen := map[int]bool{}
	for i := range in {
		m := &in[i]
		if seen[*m.NodeID] {
			continue
		}
		seen[*m.NodeID] = true
		weight := 1
		if m.Weight != nil {
			weight = max(*m.Weight, 1)
		}
		rows = append(rows, database.NodeGroupMember{
			GroupID: groupID, NodeID: *m.NodeID, Weight: weight, Pinned: m.Pinned != nil && *m.Pinned,
		})
	}
	return rows, ""
}

func (a *App) auditNodeGroup(c *gin.Context, action string, g *database.NodeGroup, detail map[string]any) {
	uv := core.GetUser(c)
	sub, name := uv.User.Sub, services.BuildUserView(uv.User).Username
	tid := strconv.Itoa(g.ID)
	_ = a.audit(c, core.AuditInput{
		Action: action, ActorSub: &sub, ActorName: name, Scope: core.AuditScopeAdmin,
		TargetType: strPtr("node_group"), TargetID: &tid, Detail: detail,
		IP: strPtr(clientIP(c)),
	})
}

func (a *App) nodeGroupsCreate(c *gin.Context) {
	var in nodeGroupInput
	if err := c.ShouldBindJSON(&in); err != nil || in.Name == nil || strings.TrimSpace(*in.Name) == "" {
		a.fail(c, http.StatusUnprocessableEntity, "name is required.")
		return
	}
	name := strings.TrimSpace(*in.Name)
	var clash int64
	a.GDB.Model(&database.NodeGroup{}).Where("name = ?", name).Count(&clash)
	if clash > 0 {
		a.fail(c, http.StatusConflict, "Node group name already exists.")
		return
	}
	if _, msg := a.buildMemberRows(0, in.Members); msg != "" {
		a.fail(c, http.StatusUnprocessableEntity, msg)
		return
	}
	slug := a.uniqueNodeGroupSlug(name)
	g := database.NodeGroup{Slug: &slug, Name: name, Description: in.Description}
	if in.ProbeURL != nil {
		if u := strings.TrimSpace(*in.ProbeURL); u != "" {
			g.ProbeURL = &u
		}
	}
	if in.ProbeIntervalSeconds != nil && *in.ProbeIntervalSeconds > 0 {
		g.ProbeIntervalSeconds = *in.ProbeIntervalSeconds
	}
	err := a.GDB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&g).Error; err != nil {
			return err
		}
		rows, _ := a.buildMemberRows(g.ID, in.Members)
		if len(rows) == 0 {
			return nil
		}
		return tx.Create(&rows).Error
	})
	if err != nil {
		a.internal(c, err)
		return
	}
	a.auditNodeGroup(c, "node_group.create", &g, map[string]any{"name": g.Name, "member_count": len(in.Members)})
	c.JSON(http.StatusCreated, a.buildNodeGroupView(&g))
}

func (a *App) nodeGroupsUpdate(c *gin.Context) {
	id, _ := strconv.Atoi(c.Param("id"))
	var g database.NodeGroup
	if err := a.GDB.First(&g, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Node group not found.")
		return
	}
	var in nodeGroupInput
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	if in.Name != nil && strings.TrimSpace(*in.Name) != g.Name {
		var clash int64
		a.GDB.Model(&database.NodeGroup{}).Where("name = ? AND id <> ?", strings.TrimSpace(*in.Name), g.ID).Count(&clash)
		if clash > 0 {
			a.fail(c, http.StatusConflict, "Node group name already exists.")
			return
		}
		g.Name = strings.TrimSpace(*in.Name)
	}
	if in.Description != nil {
		g.Description = in.Description
	}
	if in.ProbeURL != nil {
		if u := strings.TrimSpace(*in.ProbeURL); u == "" {
			g.ProbeURL = nil
		} else {
			g.ProbeURL = &u
		}
	}
	if in.ProbeIntervalSeconds != nil {
		g.ProbeIntervalSeconds = max(*in.ProbeIntervalSeconds, 0)
	}
	if err := a.GDB.Save(&g).Error; err != nil {
		a.internal(c, err)
		return
	}
	a.auditNodeGroup(c, "node_group.update", &g, map[string]any{"name": g.Name})
	c.JSON(http.StatusOK, a.buildNodeGroupView(&g))
}

func (a *App) nodeGroupsDelete(c *gin.Context) {
	id, _ := strconv.Atoi(c.Param("id"))
	var g database.NodeGroup
	if err := a.GDB.First(&g, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Node group not found.")
		return
	}
	if g.IsSystem || (g.Slug != nil && (*g.Slug == "default" || *g.Slug == "system")) {
		a.fail(c, http.StatusBadRequest, "System node groups cannot be deleted.")
		return
	}
	err := a.GDB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("group_id = ?", g.ID).Delete(&database.NodeGroupMember{}).Error; err != nil {
			return err
		}
		return tx.Delete(&g).Error
	})
	if err != nil {
		a.internal(c, err)
		return
	}
	a.auditNodeGroup(c, "node_group.delete", &g, map[string]any{"name": g.Name})
	c.Status(http.StatusNoContent)
}

func (a *App) platformNodeGroupMembers(c *gin.Context) {
	var body struct {
		Members []nodeGroupMemberInput `json:"members"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Members == nil {
		a.fail(c, http.StatusUnprocessableEntity, "Expected a members array.")
		return
	}
	a.replaceNodeGroupMembers(c, body.Members)
}

func (a *App) nodeGroupsMembers(c *gin.Context) {
	var in []nodeGroupMemberInput
	if err := c.ShouldBindJSON(&in); err != nil {
		a.fail(c, http.StatusUnprocessableEntity, "invalid payload.")
		return
	}
	a.replaceNodeGroupMembers(c, in)
}

func (a *App) replaceNodeGroupMembers(c *gin.Context, in []nodeGroupMemberInput) {
	id, _ := strconv.Atoi(c.Param("id"))
	var g database.NodeGroup
	if err := a.GDB.First(&g, id).Error; err != nil {
		a.fail(c, http.StatusNotFound, "Node group not found.")
		return
	}
	rows, msg := a.buildMemberRows(g.ID, in)
	if msg != "" {
		a.fail(c, http.StatusUnprocessableEntity, msg)
		return
	}
	err := a.GDB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("group_id = ?", g.ID).Delete(&database.NodeGroupMember{}).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		return tx.Create(&rows).Error
	})
	if err != nil {
		a.internal(c, err)
		return
	}
	a.auditNodeGroup(c, "node_group.members", &g, map[string]any{"name": g.Name, "member_count": len(rows)})
	c.JSON(http.StatusOK, a.buildNodeGroupView(&g))
}

// RegisterNodeRoutes wires /api/admin/nodes and /api/admin/node-groups.
func RegisterNodeRoutes(g *gin.RouterGroup, a *App) {
	g.GET("/nodes", a.nodesList)
	g.POST("/nodes", a.nodesCreate)
	g.PATCH("/nodes/:id", a.nodesUpdate)
	g.DELETE("/nodes/:id", core.RequireOwner(), a.nodesDelete)
	g.POST("/nodes/:id/probe", a.nodesProbe)
	g.GET("/node-groups", a.nodeGroupsList)
	g.POST("/node-groups", a.nodeGroupsCreate)
	g.PATCH("/node-groups/:id", a.nodeGroupsUpdate)
	g.DELETE("/node-groups/:id", core.RequireOwner(), a.nodeGroupsDelete)
	g.PUT("/node-groups/:id/members", a.nodeGroupsMembers)
}
