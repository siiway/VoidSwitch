package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/siiway/voidswitch/internal/constants"
	"github.com/siiway/voidswitch/internal/core"
	"github.com/siiway/voidswitch/internal/database"
)

func TestChatMessageActions(t *testing.T) {
	f, id, path := runFixture(t)
	requests := stubRunRounds(t, runFinished, runFinished, runFinished)
	request := func(actor database.User, method, path, body string, status int) string {
		t.Helper()
		w := f.serve(f.browserRequest(t, method, path, body, actor))
		if w.Code != status {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	request(f.member, "POST", path, runInputJSON, 200)
	second := strings.NewReplacer("abc", "def", "1", "2", "hello", "second").Replace(runInputJSON)
	request(f.member, "POST", path, second, 200)
	db := f.app.GDB
	var msgs []database.ChatMessage
	if err := db.Where("conversation_id = ?", id).Order("seq").Find(&msgs).Error; err != nil || len(msgs) != 4 {
		t.Fatal(msgs, err)
	}
	base := strings.TrimSuffix(path, "runs") + "messages/"
	user := base + fmt.Sprint(msgs[2].ID)
	reply := base + fmt.Sprint(msgs[3].ID)
	regen := `{"version":3,"regenerate":true}`
	request(f.owner, "POST", reply+"/fork", regen, 404)
	request(f.owner, "DELETE", reply+"?version=3&user_id="+fmt.Sprint(f.member.ID), "", 403)
	request(f.member, "POST", reply+"/fork", `{"version":0}`, 422)
	request(f.member, "POST", reply+"/fork", `{"version":3,"user_id":1}`, 422)
	request(f.member, "POST", user+"/fork", regen, 422)
	request(f.member, "DELETE", user+"?version=2", "", 409)
	var fork chatForkResult
	if err := json.Unmarshal([]byte(request(f.member, "POST", reply+"/fork", regen, 200)), &fork); err != nil || fork.Prompt != "second" || fork.Conversation.ID == id || fork.Conversation.Version != 1 {
		t.Fatal(fork, err)
	}
	request(f.member, "POST", fmt.Sprintf("/api/me/chat/conversations/%d/runs", fork.Conversation.ID), strings.Replace(runInputJSON, "hello", fork.Prompt, 1), 200)
	if len(*requests) != 3 {
		t.Fatal(len(*requests))
	}
	history := (*requests)[2].Body["messages"].([]any)
	if len(history) != 3 || history[1].(map[string]any)["content"] != "你好" || history[2].(map[string]any)["content"] != "second" {
		t.Fatal(history)
	}
	request(f.member, "DELETE", user+"?version=3", "", 200)
	request(f.member, "POST", reply+"/fork", `{"version":4,"regenerate":true}`, 422)
	request(f.member, "DELETE", reply+"?version=4", "", 200)
	request(f.member, "POST", path, second, 200)
	request(f.member, "PATCH", strings.TrimSuffix(path, "/runs"), `{"version":5,"archived":true}`, 200)
	first := base + fmt.Sprint(msgs[0].ID)
	request(f.member, "POST", first+"/fork", `{"version":6}`, 409)
	request(f.member, "DELETE", first+"?version=6", "", 409)
	var logs int64
	if err := db.Model(&database.RequestLog{}).Count(&logs).Error; err != nil || logs != 3 || len(*requests) != 3 {
		t.Fatal(logs, err)
	}
}

func TestChatForkCleanupKeepsSource(t *testing.T) {
	f, id, path := runFixture(t)
	stubRunRounds(t, runFinished)
	w := f.serve(f.browserRequest(t, "POST", path, runInputJSON, f.member))
	if w.Code != 200 {
		t.Fatal(w.Body)
	}
	db := f.app.GDB
	var msg database.ChatMessage
	if err := db.Where("conversation_id = ?", id).First(&msg).Error; err != nil {
		t.Fatal(err)
	}
	limit, enabled := 2, true
	if err := db.Create(&database.ChatPolicy{UserID: &f.member.ID, MaxConversations: &limit, AutoCleanup: &enabled}).Error; err != nil {
		t.Fatal(err)
	}
	other := database.ChatConversation{UserID: f.member.ID, Model: "m", Title: "other", LastActivityAt: time.Now().UTC().Add(time.Minute)}
	if err := db.Create(&other).Error; err != nil {
		t.Fatal(err)
	}
	path = fmt.Sprintf("%smessages/%d/fork", strings.TrimSuffix(path, "runs"), msg.ID)
	w = f.serve(f.browserRequest(t, "POST", path, `{"version":2}`, f.member))
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	var ids []int
	if err := db.Model(&database.ChatConversation{}).Where("user_id = ?", f.member.ID).Order("id").Pluck("id", &ids).Error; err != nil || len(ids) != 2 || ids[0] != id || ids[1] == other.ID {
		t.Fatal(ids, err)
	}
}

func TestChatForkMiddleTurnExcludesFutureAndKeepsUnicode(t *testing.T) {
	f, id, path := runFixture(t)
	reply := func(content string) string {
		return fmt.Sprintf("data: {\"choices\":[{\"delta\":{\"content\":\"%s\"}}]}\n\n", content) +
			`data: {"choices":[{"delta":{},"finish_reason":"stop"}]}` + "\n\ndata: [DONE]\n\n"
	}
	requests := stubRunRounds(t, reply("答复一🙂"), reply("答复二🚀"), reply("答复三✨"), runFinished, runFinished)
	send := func(convPath string, version int, content, clientKey string) {
		t.Helper()
		body := fmt.Sprintf(`{"version":%d,"content":%q,"client_key":%q,"model":"open-model"}`, version, content, clientKey)
		if w := f.serve(f.browserRequest(t, "POST", convPath, body, f.member)); w.Code != 200 {
			t.Fatal(w.Code, w.Body)
		}
	}
	for i, prompt := range []string{"第一轮🙂", "第二轮🚀", "第三轮✨"} {
		send(path, i+1, prompt, fmt.Sprintf("turn-%d", i+1))
	}
	db := f.app.GDB
	var source []database.ChatMessage
	if err := db.Where("conversation_id = ?", id).Order("seq").Find(&source).Error; err != nil || len(source) != 6 {
		t.Fatal(source, err)
	}
	base := strings.TrimSuffix(path, "runs") + "messages/"
	var userFork chatForkResult
	w := f.serve(f.browserRequest(t, "POST", base+fmt.Sprint(source[2].ID)+"/fork", `{"version":4}`, f.member))
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &userFork); err != nil || userFork.Prompt != "" || userFork.Conversation.ID == id || userFork.Conversation.Version != 1 {
		t.Fatal(userFork, err)
	}
	var copied []database.ChatMessage
	if err := db.Where("conversation_id = ?", userFork.Conversation.ID).Order("seq").Find(&copied).Error; err != nil || len(copied) != 3 {
		t.Fatal(copied, err)
	}
	wantBytes := int64(len(userFork.Conversation.Title) + len(userFork.Conversation.Model))
	for i, msg := range copied {
		if msg.Seq != i+1 || msg.Content != source[i].Content || msg.Bytes != int64(len(source[i].Content)) || msg.State != "completed" {
			t.Fatal(msg, source[i])
		}
		wantBytes += msg.Bytes
	}
	if userFork.Conversation.Bytes != wantBytes {
		t.Fatal(userFork.Conversation.Bytes, wantBytes)
	}
	send(fmt.Sprintf("/api/me/chat/conversations/%d/runs", userFork.Conversation.ID), 1, "新问题", "fork-user")
	if len(*requests) != 4 {
		t.Fatal(len(*requests))
	}
	checkHistory := func(requestIndex int, wantContents, wantRoles []string) {
		t.Helper()
		history := (*requests)[requestIndex].Body["messages"].([]any)
		if len(history) != len(wantContents) {
			t.Fatal(history)
		}
		for i, item := range history {
			msg := item.(map[string]any)
			if msg["content"] != wantContents[i] || msg["role"] != wantRoles[i] {
				t.Fatal(i, history)
			}
		}
	}
	checkHistory(3, []string{"第一轮🙂", "答复一🙂", "第二轮🚀", "新问题"}, []string{"user", "assistant", "user", "user"})
	var regenFork chatForkResult
	w = f.serve(f.browserRequest(t, "POST", base+fmt.Sprint(source[3].ID)+"/fork", `{"version":4,"regenerate":true}`, f.member))
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &regenFork); err != nil || regenFork.Prompt != "第二轮🚀" || regenFork.Conversation.ID == id || regenFork.Conversation.Version != 1 {
		t.Fatal(regenFork, err)
	}
	var regenMsgs []database.ChatMessage
	if err := db.Where("conversation_id = ?", regenFork.Conversation.ID).Order("seq").Find(&regenMsgs).Error; err != nil || len(regenMsgs) != 2 {
		t.Fatal(regenMsgs, err)
	}
	for i, msg := range regenMsgs {
		if msg.Content != source[i].Content || msg.Bytes != int64(len(source[i].Content)) {
			t.Fatal(msg, source[i])
		}
	}
	send(fmt.Sprintf("/api/me/chat/conversations/%d/runs", regenFork.Conversation.ID), 1, regenFork.Prompt, "fork-regen")
	if len(*requests) != 5 {
		t.Fatal(len(*requests))
	}
	checkHistory(4, []string{"第一轮🙂", "答复一🙂", "第二轮🚀"}, []string{"user", "assistant", "user"})
	var unchanged []database.ChatMessage
	if err := db.Where("conversation_id = ?", id).Order("seq").Find(&unchanged).Error; err != nil || len(unchanged) != len(source) {
		t.Fatal(unchanged, err)
	}
	for i, msg := range unchanged {
		if msg.ID != source[i].ID || msg.Content != source[i].Content || msg.Bytes != source[i].Bytes {
			t.Fatal(msg, source[i])
		}
	}
}

func TestChatForkRegenerateNeedsPrompt(t *testing.T) {
	f, id, path := runFixture(t)
	stubRunRounds(t, runFinished)
	if w := f.serve(f.browserRequest(t, "POST", path, `{"version":1,"content":"问题🙂","client_key":"regen","model":"open-model"}`, f.member)); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	db := f.app.GDB
	var messages []database.ChatMessage
	if err := db.Where("conversation_id = ?", id).Order("seq").Find(&messages).Error; err != nil || len(messages) != 2 {
		t.Fatal(messages, err)
	}
	base := strings.TrimSuffix(path, "runs") + "messages/"
	if w := f.serve(f.browserRequest(t, "DELETE", base+fmt.Sprint(messages[0].ID)+"?version=2", "", f.member)); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if w := f.serve(f.browserRequest(t, "POST", base+fmt.Sprint(messages[1].ID)+"/fork", `{"version":3,"regenerate":true}`, f.member)); w.Code != 422 {
		t.Fatal(w.Code, w.Body)
	}
	var conversations int64
	if err := db.Model(&database.ChatConversation{}).Count(&conversations).Error; err != nil || conversations != 1 {
		t.Fatal(conversations, err)
	}
	var fork chatForkResult
	w := f.serve(f.browserRequest(t, "POST", base+fmt.Sprint(messages[1].ID)+"/fork", `{"version":3}`, f.member))
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &fork); err != nil || fork.Prompt != "" || fork.Conversation.ID == id || fork.Conversation.Version != 1 {
		t.Fatal(fork, err)
	}
	var copied []database.ChatMessage
	if err := db.Where("conversation_id = ?", fork.Conversation.ID).Order("seq").Find(&copied).Error; err != nil || len(copied) != 1 || copied[0].Content != "你好" || copied[0].Seq != messages[1].Seq || copied[0].Bytes != 6 {
		t.Fatal(copied, err)
	}
}

func TestChatMessageActionsPermissionIsolation(t *testing.T) {
	f, id, path := runFixture(t)
	stubRunRounds(t, runFinished)
	body := `{"version":1,"content":"你好🙂","client_key":"iso","model":"open-model"}`
	if w := f.serve(f.browserRequest(t, "POST", path, body, f.member)); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	db := f.app.GDB
	var messages []database.ChatMessage
	if err := db.Where("conversation_id = ?", id).Order("seq").Find(&messages).Error; err != nil || len(messages) != 2 {
		t.Fatal(messages, err)
	}
	base := strings.TrimSuffix(path, "runs") + "messages/"
	userPath := base + fmt.Sprint(messages[0].ID)
	replyPath := base + fmt.Sprint(messages[1].ID)
	for _, tc := range []struct {
		method, target, body string
		status               int
		actor                database.User
	}{
		{"POST", replyPath + "/fork", `{"version":2}`, 404, f.outsider},
		{"POST", replyPath + "/fork", `{"version":2,"regenerate":true}`, 404, f.outsider},
		{"DELETE", userPath + "?version=2", "", 404, f.outsider},
		{"DELETE", userPath + "?version=2&user_id=" + fmt.Sprint(f.member.ID), "", 403, f.outsider},
		{"POST", userPath + "/fork?user_id=" + fmt.Sprint(f.member.ID), `{"version":2}`, 403, f.outsider},
		{"DELETE", userPath + "?version=2&user_id=" + fmt.Sprint(f.outsider.ID), "", 403, f.member},
	} {
		if w := f.serve(f.browserRequest(t, tc.method, tc.target, tc.body, tc.actor)); w.Code != tc.status {
			t.Fatalf("%s %s: %d %s", tc.method, tc.target, w.Code, w.Body)
		}
	}
	var conversations []database.ChatConversation
	if err := db.Order("id").Find(&conversations).Error; err != nil || len(conversations) != 1 || conversations[0].ID != id || conversations[0].Version != 2 {
		t.Fatal(conversations, err)
	}
	var runs int64
	if err := db.Model(&database.ChatRun{}).Count(&runs).Error; err != nil || runs != 1 {
		t.Fatal(runs, err)
	}
	var unchanged []database.ChatMessage
	if err := db.Order("id").Find(&unchanged).Error; err != nil || len(unchanged) != len(messages) {
		t.Fatal(unchanged, err)
	}
	for i, msg := range unchanged {
		if msg.ID != messages[i].ID || msg.Content != messages[i].Content || msg.Bytes != int64(len(messages[i].Content)) {
			t.Fatal(msg, messages[i])
		}
	}
}

func TestChatMessageActionsPostgres(t *testing.T) {
	dsn := os.Getenv("VOIDSWITCH_TEST_CHAT_ACTIONS_URL")
	if dsn == "" {
		t.Skip("requires isolated PostgreSQL")
	}
	db, err := database.Open(dsn, false)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	f := newDashboardChatFixture(t)
	tx := db.Gorm.Begin()
	defer tx.Rollback()
	f.app.GDB = tx
	f.router = gin.New()
	RegisterMeRoutes(f.router.Group("/api", core.SessionAuth(tx, f.app.Cfg)), f.app)
	create := func(row any) {
		t.Helper()
		if err := tx.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	u := database.User{Sub: "actions", Role: string(constants.RoleMember), Enabled: true, TeamIDs: database.JSONOf([]string{})}
	create(&u)
	p := database.ChatPersonaRevision{UserID: u.ID, PersonaID: 1, SkillIDs: []int{}, MCPIDs: []int{}}
	create(&p)
	src := database.ChatConversation{UserID: u.ID, Version: 1, Model: "model", Title: "标题", PersonaRevisionID: &p.ID, LastActivityAt: time.Now()}
	create(&src)
	run := database.ChatRun{ConversationID: src.ID, UserID: u.ID, Model: src.Model, State: "waiting", ClientKey: "orig", LeaseUntil: time.Now()}
	create(&run)
	msgs := []database.ChatMessage{}
	for i, role := range []string{"user", "assistant", "tool"} {
		msgs = append(msgs, database.ChatMessage{ConversationID: src.ID, RunID: run.ID, Seq: i + 1, Role: role, Content: role, State: "completed", Bytes: int64(len(role))})
	}
	create(&msgs)
	request := func(method, suffix, body string, status int) string {
		t.Helper()
		w := f.serve(f.browserRequest(t, method, fmt.Sprintf("/api/me/chat/conversations/%d/messages/%s", src.ID, suffix), body, u))
		if w.Code != status {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	path := fmt.Sprintf("%d/fork", msgs[2].ID)
	request("POST", path, `{"version":1}`, 409)
	if err := tx.Model(&run).Updates(map[string]any{"state": "completed", "message_id": msgs[1].ID}).Error; err != nil {
		t.Fatal(err)
	}
	maxCount, cleanup := 1, true
	create(&database.ChatPolicy{UserID: &u.ID, MaxConversations: &maxCount, AutoCleanup: &cleanup})
	request("POST", path, `{"version":1}`, 409)
	if err := tx.Model(&database.ChatPolicy{}).Where("user_id = ?", u.ID).Update("max_conversations", 2).Error; err != nil {
		t.Fatal(err)
	}
	var fork chatForkResult
	if err := json.Unmarshal([]byte(request("POST", path, `{"version":1}`, 200)), &fork); err != nil {
		t.Fatal(err)
	}
	c := fork.Conversation
	if c.Model != src.Model || c.PersonaRevisionID == nil || *c.PersonaRevisionID != p.ID || c.Bytes != int64(len("标题modeluserassistanttool")) {
		t.Fatal(c)
	}
	var copied database.ChatRun
	if err := tx.Where("conversation_id = ?", c.ID).Take(&copied).Error; err != nil || copied.MessageID == 0 || copied.MessageID == msgs[1].ID || copied.ClientKey == run.ClientKey {
		t.Fatal(copied, err)
	}
	request("DELETE", fmt.Sprintf("%d?version=1", msgs[1].ID), "", 200)
	if err := tx.Exec("SET CONSTRAINTS ALL IMMEDIATE").Error; err != nil {
		t.Fatal(err)
	}
	var remaining []database.ChatMessage
	if err := tx.Where("conversation_id = ?", src.ID).Order("seq").Find(&remaining).Error; err != nil || len(remaining) != 2 || remaining[1].RunID != run.ID {
		t.Fatal(remaining, err)
	}
}
