package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/cryptoutil"
	"github.com/siiway/voidswitch/internal/database"
	"github.com/siiway/voidswitch/internal/services"
)

func chatMCPAllowed(service database.ChatMCPService, groups []int) bool {
	return service.Enabled && (service.GroupIDs == nil || slices.ContainsFunc(groups, func(id int) bool { return slices.Contains(service.GroupIDs, id) }))
}

func allowedChatMCP(tx *gorm.DB, uid, id int) (database.ChatMCPService, error) {
	var row database.ChatMCPService
	if err := tx.Session(&gorm.Session{}).Where("id = ?", id).First(&row).Error; err != nil {
		return row, err
	}
	groups, err := services.UserGroupIDs(tx.Session(&gorm.Session{NewDB: true}), uid)
	if err != nil {
		return row, err
	}
	if !chatMCPAllowed(row, groups) {
		return row, gorm.ErrRecordNotFound
	}
	return row, nil
}

func (a *App) listChatCatalog(c *gin.Context) {
	var rows []database.ChatMCPService
	err := a.GDB.Order("id").Limit(100).Find(&rows).Error
	a.resourceReply(c, gin.H{"items": rows}, err)
}

func (a *App) listChatMCP(c *gin.Context) {
	uid := core.GetUser(c).User.ID
	groups, err := services.UserGroupIDs(a.GDB, uid)
	if err != nil {
		a.internal(c, err)
		return
	}
	var rows []database.ChatMCPService
	if err := a.GDB.Where("enabled = ?", true).Order("id").Limit(100).Find(&rows).Error; err != nil {
		a.internal(c, err)
		return
	}
	var configured []int
	if err := a.GDB.Model(&database.ChatMCPCredential{}).Where("user_id = ?", uid).Pluck("service_id", &configured).Error; err != nil {
		a.internal(c, err)
		return
	}
	items := []gin.H{}
	for _, row := range rows {
		if chatMCPAllowed(row, groups) {
			items = append(items, gin.H{"id": row.ID, "name": row.Name, "configured": slices.Contains(configured, row.ID)})
		}
	}
	c.JSON(200, gin.H{"items": items})
}

func (a *App) writeChatCatalog(c *gin.Context) {
	var in struct {
		Name      *string         `json:"name"`
		URL       *string         `json:"url"`
		Transport *string         `json:"transport"`
		Enabled   *bool           `json:"enabled"`
		GroupIDs  json.RawMessage `json:"group_ids"`
	}
	id, ok := bindResource(c, &in)
	if !ok {
		a.fail(c, 400, "Invalid MCP service")
		return
	}
	var row database.ChatMCPService
	err := a.GDB.Transaction(func(tx *gorm.DB) error {
		audit := func(action string) error {
			actor := core.GetUser(c)
			return core.RecordAudit(tx, core.AuditInput{
				Action: "chat.mcp.catalog." + action, Via: "chat", Scope: core.AuditScopeAdmin,
				ActorSub: &actor.User.Sub, ActorName: servicesName(actor), IP: strPtr(clientIP(c)),
				TargetType: strPtr("chat_mcp_service"), TargetID: strPtr(strconv.Itoa(row.ID)),
			})
		}
		if id != 0 {
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&row, id).Error; err != nil {
				return err
			}
			if c.Request.Method == http.MethodDelete {
				if err := tx.Where("service_id = ?", id).Delete(&database.ChatMCPCredential{}).Error; err != nil {
					return err
				}
				if err := tx.Delete(&row).Error; err != nil {
					return err
				}
				return audit("delete")
			}
		}
		oldURL, oldTransport := row.URL, row.Transport
		if in.Name != nil {
			row.Name = strings.TrimSpace(*in.Name)
		}
		if in.Enabled != nil {
			row.Enabled = *in.Enabled
		}
		if in.GroupIDs != nil && json.Unmarshal(in.GroupIDs, &row.GroupIDs) != nil {
			return errInvalidResource
		}
		if in.URL != nil {
			row.URL = strings.TrimSpace(*in.URL)
		}
		if in.Transport != nil {
			row.Transport = *in.Transport
		}
		if !validResourceName(row.Name) || !validChatEndpoint(row.URL) || (row.Transport != "http" && row.Transport != "sse") || !validResourceIDs(row.GroupIDs, 256) {
			return errInvalidResource
		}
		if len(row.GroupIDs) > 0 {
			var n int64
			if err := tx.Model(&database.RoleGroup{}).Where("id IN ?", row.GroupIDs).Count(&n).Error; err != nil {
				return err
			}
			if int(n) != len(row.GroupIDs) {
				return errInvalidResource
			}
		}
		if err := checkResourceName(tx.Model(&database.ChatMCPService{}).Where("id <> ?", id), row.Name, id == 0); err != nil {
			return err
		}
		if id != 0 && (oldURL != row.URL || oldTransport != row.Transport) {
			if err := tx.Where("service_id = ?", id).Delete(&database.ChatMCPCredential{}).Error; err != nil {
				return err
			}
		}
		if err := tx.Save(&row).Error; err != nil {
			return err
		}
		if id == 0 {
			return audit("create")
		}
		return audit("update")
	})
	a.resourceReply(c, row, err)
}

func (a *App) chatCredentialKey(uid int, row database.ChatMCPService) string {
	return fmt.Sprintf("%s:chat-mcp:%d:%d:%s:%s", a.Cfg.Server.SecretKey, uid, row.ID, row.Transport, row.URL)
}

func (a *App) writeChatCredential(c *gin.Context) {
	var in struct {
		Credential *string `json:"credential"`
	}
	id, ok := bindResource(c, &in)
	if !ok || (in.Credential == nil && c.Request.Method != http.MethodDelete) {
		a.fail(c, 400, "Invalid credential")
		return
	}
	uid := core.GetUser(c).User.ID
	configured := in.Credential != nil && *in.Credential != ""
	err := a.chatWrite(uid, 0, func(tx *gorm.DB) error {
		if !configured {
			return tx.Where("user_id = ? AND service_id = ?", uid, id).Delete(&database.ChatMCPCredential{}).Error
		}
		if len(*in.Credential) > 4096 || strings.IndexFunc(*in.Credential, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
			return errInvalidResource
		}
		row, err := allowedChatMCP(tx.Clauses(clause.Locking{Strength: "SHARE"}), uid, id)
		if err != nil {
			return err
		}
		ct, err := cryptoutil.EncryptSecret(*in.Credential, a.chatCredentialKey(uid, row))
		if err != nil {
			return err
		}
		cred := database.ChatMCPCredential{UserID: uid, ServiceID: id, Ciphertext: ct, Bytes: int64(len(*in.Credential))}
		return tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&cred).Error
	})
	a.resourceReply(c, gin.H{"id": id, "configured": configured}, err)
}
