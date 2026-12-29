package services

import "context"

// ChatLink is the server-side attribution of one gateway request to a chat
// conversation, message and run. It travels in the request context so every
// upstream call a run makes (including tool rounds and retries) records the
// same link on its request-log row.
type ChatLink struct {
	ConversationID int
	MessageID      int
	RunID          int
}

type chatLinkKey struct{}

// WithChatLink stamps the chat conversation/message/run attribution onto a
// request context. Nil contexts are tolerated and produce a fresh background
// context carrying the link.
func WithChatLink(ctx context.Context, conversationID, messageID, runID int) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, chatLinkKey{}, ChatLink{
		ConversationID: conversationID,
		MessageID:      messageID,
		RunID:          runID,
	})
}

// ChatLinkFromContext reads the attribution stamped by WithChatLink. A context
// without a link returns the zero ChatLink.
func ChatLinkFromContext(ctx context.Context) ChatLink {
	if ctx == nil {
		return ChatLink{}
	}
	link, _ := ctx.Value(chatLinkKey{}).(ChatLink)
	return link
}
