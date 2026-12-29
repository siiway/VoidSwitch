package handlers

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

var errInvalidResource = errors.New("invalid chat resource")
var errDuplicateResource = errors.New("chat resource already exists")

func (a *App) registerChatResources(chat *gin.RouterGroup) {
	chat.GET("/personas", a.listChatPersonas)
	chat.GET("/skills", a.listChatSkills)
	chat.GET("/mcp", a.listChatMCP)
	chat.PUT("/mcp/:id", a.writeChatCredential)
	chat.DELETE("/mcp/:id", a.writeChatCredential)
	catalog := chat.Group("/mcp/catalog", core.RequireOwner())
	catalog.GET("", a.listChatCatalog)
	for _, method := range []string{http.MethodPost, http.MethodPatch, http.MethodDelete} {
		suffix := "/:id"
		if method == http.MethodPost {
			suffix = ""
		}
		chat.Handle(method, "/personas"+suffix, a.writeChatPersona)
		chat.Handle(method, "/skills"+suffix, a.writeChatSkill)
		catalog.Handle(method, suffix, a.writeChatCatalog)
	}
}

func chatResourceBytes(tx *gorm.DB, userID int) (int64, error) {
	var total int64
	err := tx.Raw(`SELECT COALESCE(SUM(bytes),0) FROM (
 SELECT bytes FROM chat_persona_revisions p WHERE user_id = ? AND (current OR EXISTS (SELECT 1 FROM chat_conversations c WHERE c.user_id = p.user_id AND c.persona_revision_id = p.id)) UNION ALL
 SELECT bytes FROM chat_skills WHERE user_id = ? UNION ALL
 SELECT bytes FROM chat_mcp_credentials WHERE user_id = ?) resources`, userID, userID, userID).Scan(&total).Error
	return total, err
}

func validateChatPersona(tx *gorm.DB, userID, revisionID int) error {
	var p database.ChatPersonaRevision
	return tx.Where("user_id = ? AND current = ? AND id = ?", userID, true, revisionID).First(&p).Error
}

func (a *App) resourceReply(c *gin.Context, data any, err error) {
	switch {
	case err == nil:
		c.JSON(http.StatusOK, data)
	case errors.Is(err, errChatQuota):
		a.fail(c, 409, errChatQuota.Error())
	case errors.Is(err, gorm.ErrRecordNotFound):
		a.fail(c, 404, "Chat resource not found")
	case errors.Is(err, errInvalidResource):
		a.fail(c, 400, errInvalidResource.Error())
	case errors.Is(err, errDuplicateResource), errors.Is(err, gorm.ErrDuplicatedKey):
		a.fail(c, 409, errDuplicateResource.Error())
	default:
		a.fail(c, 500, "Cannot save or load chat resource")
	}
}

func (a *App) listChatPersonas(c *gin.Context) {
	var rows []database.ChatPersonaRevision
	err := a.GDB.Where("user_id = ? AND current = ?", core.GetUser(c).User.ID, true).Order("persona_id").Limit(100).Find(&rows).Error
	a.resourceReply(c, gin.H{"items": rows}, err)
}

func (a *App) listChatSkills(c *gin.Context) {
	var rows []database.ChatSkill
	err := a.GDB.Where("user_id = ?", core.GetUser(c).User.ID).Order("id").Limit(100).Find(&rows).Error
	a.resourceReply(c, gin.H{"items": rows}, err)
}

func bindResource(c *gin.Context, in any) (int, bool) {
	var id int
	if c.Request.Method != http.MethodPost {
		n, err := strconv.Atoi(c.Param("id"))
		if err != nil || n <= 0 {
			return 0, false
		}
		id = n
	}
	if c.Request.Method != http.MethodDelete {
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		data, err := c.GetRawData()
		if err != nil || !utf8.Valid(data) || json.Unmarshal(data, in) != nil || strings.TrimSpace(string(data)) == "null" {
			return 0, false
		}
	}
	return id, true
}

func validResourceName(s string) bool {
	return s != "" && len(s) <= 128 && strings.IndexFunc(s, unicode.IsControl) < 0
}

func checkResourceName(q *gorm.DB, name string, creating bool) error {
	var n int64
	if creating {
		if err := q.Session(&gorm.Session{}).Count(&n).Error; err != nil {
			return err
		}
		if n >= 100 {
			return errInvalidResource
		}
	}
	if err := q.Where("name = ?", name).Count(&n).Error; err != nil {
		return err
	}
	if n != 0 {
		return errDuplicateResource
	}
	return nil
}

func validResourceIDs(ids []int, limit int) bool {
	if len(ids) > limit {
		return false
	}
	seen := map[int]bool{}
	for _, id := range ids {
		if id <= 0 || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

const chatSkillContextLimit = 128 << 10

func validateSkillContexts(tx *gorm.DB, uid, changedID int, selected []int) error {
	sets := [][]int{selected}
	if changedID != 0 {
		var revisions []database.ChatPersonaRevision
		if err := tx.Select("skill_ids").Where("user_id = ?", uid).Find(&revisions).Error; err != nil {
			return err
		}
		sets = nil
		for _, rev := range revisions {
			if slices.Contains(rev.SkillIDs, changedID) {
				sets = append(sets, rev.SkillIDs)
			}
		}
	}
	needed := map[int]bool{}
	var ids []int
	for _, set := range sets {
		for _, id := range set {
			if !needed[id] {
				ids = append(ids, id)
				needed[id] = true
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var skills []database.ChatSkill
	if err := tx.Where("user_id = ? AND id IN ? AND enabled = ?", uid, ids, true).Find(&skills).Error; err != nil {
		return err
	}
	if changedID == 0 && len(skills) != len(selected) {
		return errInvalidResource
	}
	sizes := map[int]int{}
	for _, skill := range skills {
		data, err := json.Marshal(skill)
		if err != nil {
			return err
		}
		sizes[skill.ID] = len(data) + 1
	}
	for _, set := range sets {
		size := 1
		for _, id := range set {
			size += sizes[id]
		}
		if size > chatSkillContextLimit {
			return errInvalidResource
		}
	}
	return nil
}

func (a *App) writeChatPersona(c *gin.Context) {
	var in struct {
		Name     *string `json:"name"`
		Prompt   *string `json:"prompt"`
		SkillIDs []int   `json:"skill_ids"`
		MCPIDs   []int   `json:"mcp_ids"`
	}
	id, ok := bindResource(c, &in)
	if !ok {
		a.fail(c, 400, "Invalid persona")
		return
	}
	uid := core.GetUser(c).User.ID
	p := database.ChatPersonaRevision{UserID: uid, Current: true, SkillIDs: []int{}, MCPIDs: []int{}}
	err := a.chatWrite(uid, 0, func(tx *gorm.DB) error {
		if id != 0 {
			if err := tx.Where("user_id = ? AND persona_id = ? AND current = ?", uid, id, true).First(&p).Error; err != nil {
				return err
			}
			if err := tx.Model(&p).Update("current", false).Error; err != nil {
				return err
			}
			if err := tx.Where("user_id = ? AND current = ? AND NOT EXISTS (SELECT 1 FROM chat_conversations WHERE user_id = ? AND persona_revision_id = chat_persona_revisions.id)", uid, false, uid).Delete(&database.ChatPersonaRevision{}).Error; err != nil {
				return err
			}
			if c.Request.Method == http.MethodDelete {
				return nil
			}
			p.ID = 0
			p.Current = true
		}
		if in.Name != nil {
			p.Name = strings.TrimSpace(*in.Name)
		}
		if in.Prompt != nil {
			p.Prompt = *in.Prompt
		}
		if in.SkillIDs != nil {
			p.SkillIDs = in.SkillIDs
		}
		if in.MCPIDs != nil {
			p.MCPIDs = in.MCPIDs
		}
		if !validResourceName(p.Name) || len(p.Prompt) > 32768 || strings.ContainsRune(p.Prompt, 0) || !validResourceIDs(p.SkillIDs, 8) || !validResourceIDs(p.MCPIDs, 4) {
			return errInvalidResource
		}
		if err := checkResourceName(tx.Model(&database.ChatPersonaRevision{}).Where("user_id = ? AND current = ?", uid, true), p.Name, id == 0); err != nil {
			return err
		}
		if err := validateSkillContexts(tx, uid, 0, p.SkillIDs); err != nil {
			return err
		}
		for _, sid := range p.MCPIDs {
			if _, err := allowedChatMCP(tx, uid, sid); err != nil {
				return err
			}
		}
		refs, err := json.Marshal([][]int{p.SkillIDs, p.MCPIDs})
		if err != nil {
			return err
		}
		p.Bytes = int64(len(p.Name) + len(p.Prompt) + len(refs))
		if err := tx.Create(&p).Error; err != nil {
			return err
		}
		if id == 0 {
			p.PersonaID = p.ID
			return tx.Model(&p).Update("persona_id", p.ID).Error
		}
		return nil
	})
	a.resourceReply(c, p, err)
}

func skillSize(files map[string]string) (int64, error) {
	if strings.TrimSpace(files["SKILL.md"]) == "" || len(files) > 16 {
		return 0, errInvalidResource
	}
	var size int64
	seen := map[string]bool{}
	for file, body := range files {
		key := strings.ToLower(file)
		if !fs.ValidPath(file) || len(file) > 180 || strings.ContainsAny(file, "\\:") || strings.IndexFunc(file, unicode.IsControl) >= 0 || seen[key] || !utf8.ValidString(body) || strings.HasPrefix(strings.TrimSpace(body), "#!") {
			return 0, errInvalidResource
		}
		if file != "SKILL.md" && (!strings.HasPrefix(file, "references/") || (path.Ext(key) != ".md" && path.Ext(key) != ".txt")) {
			return 0, errInvalidResource
		}
		if strings.IndexFunc(body, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' }) >= 0 {
			return 0, errInvalidResource
		}
		seen[key] = true
		size += int64(len(file) + len(body))
	}
	if size > 65536 {
		return 0, errInvalidResource
	}
	return size, nil
}

func (a *App) writeChatSkill(c *gin.Context) {
	var in struct {
		Name    *string           `json:"name"`
		Files   map[string]string `json:"files"`
		Enabled *bool             `json:"enabled"`
	}
	id, ok := bindResource(c, &in)
	if !ok {
		a.fail(c, 400, "Invalid skill")
		return
	}
	uid := core.GetUser(c).User.ID
	row := database.ChatSkill{UserID: uid, Enabled: true}
	err := a.chatWrite(uid, 0, func(tx *gorm.DB) error {
		if id != 0 {
			if err := tx.Where("user_id = ? AND id = ?", uid, id).First(&row).Error; err != nil {
				return err
			}
			if c.Request.Method == http.MethodDelete {
				return tx.Delete(&row).Error
			}
		}
		if in.Name != nil {
			row.Name = strings.TrimSpace(*in.Name)
		}
		if in.Files != nil {
			row.Files = in.Files
		}
		if in.Enabled != nil {
			row.Enabled = *in.Enabled
		}
		size, err := skillSize(row.Files)
		if err != nil || !validResourceName(row.Name) {
			return errInvalidResource
		}
		if err := checkResourceName(tx.Model(&database.ChatSkill{}).Where("user_id = ? AND id <> ?", uid, id), row.Name, id == 0); err != nil {
			return err
		}
		row.Version++
		row.Bytes = size + int64(len(row.Name))
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		if id != 0 && row.Enabled {
			return validateSkillContexts(tx, uid, id, nil)
		}
		return nil
	})
	a.resourceReply(c, row, err)
}
