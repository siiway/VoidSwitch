package services

import (
	"context"
	"testing"
)

func TestChatLinkContextRoundTrip(t *testing.T) {
	if got := ChatLinkFromContext(context.Background()); got != (ChatLink{}) {
		t.Fatalf("empty context link = %+v", got)
	}
	if got := ChatLinkFromContext(nil); got != (ChatLink{}) {
		t.Fatalf("nil context link = %+v", got)
	}
	ctx := WithChatLink(context.Background(), 12, 34, 56)
	if got := ChatLinkFromContext(ctx); got != (ChatLink{ConversationID: 12, MessageID: 34, RunID: 56}) {
		t.Fatalf("link = %+v", got)
	}
	child, cancel := context.WithCancel(ctx)
	defer cancel()
	if got := ChatLinkFromContext(child); got.ConversationID != 12 || got.MessageID != 34 || got.RunID != 56 {
		t.Fatalf("child link = %+v", got)
	}
	if got := ChatLinkFromContext(WithChatLink(nil, 1, 2, 3)); got != (ChatLink{ConversationID: 1, MessageID: 2, RunID: 3}) {
		t.Fatalf("nil parent link = %+v", got)
	}
}
