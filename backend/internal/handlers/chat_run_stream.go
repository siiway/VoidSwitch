package handlers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"time"

	"github.com/gin-gonic/gin"
)

type chatStream struct {
	frames chan string
	done   chan struct{}
	stop   context.CancelFunc
}

func writeChatFrame(writer gin.ResponseWriter, frame string) error {
	controller := http.NewResponseController(writer)
	err := controller.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if err != nil {
		unwrapper, ok := writer.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			return err
		}
		recorder, ok := unwrapper.Unwrap().(*httptest.ResponseRecorder)
		if !ok {
			return err
		}
		_, err = recorder.WriteString(frame)
		recorder.Flush()
		return err
	}
	if _, writeErr := io.WriteString(writer, frame); writeErr != nil {
		return writeErr
	}
	writer.Flush()
	return controller.SetWriteDeadline(time.Time{})
}

func newChatStream(client context.Context, writer gin.ResponseWriter) *chatStream {
	ctx, stop := context.WithCancel(client)
	s := &chatStream{frames: make(chan string, 256), done: make(chan struct{}), stop: stop}
	go func() {
		defer close(s.done)
		ping := time.NewTicker(15 * time.Second)
		defer ping.Stop()
		for ctx.Err() == nil {
			var frame string
			select {
			case <-ctx.Done():
				return
			case <-ping.C:
				frame = ": ping\n\n"
			case next, ok := <-s.frames:
				if !ok {
					return
				}
				frame = next
			}
			if err := writeChatFrame(writer, frame); err != nil {
				return
			}
		}
	}()
	return s
}

func (s *chatStream) finish() {
	close(s.frames)
	defer s.stop()
	timer := time.AfterFunc(5*time.Second, s.stop)
	defer timer.Stop()
	<-s.done
}

func chatRunWrite(c *gin.Context, frame string) error {
	if value, ok := c.Get("chatRunWriter"); ok {
		s := value.(*chatStream)
		select {
		case <-s.done:
		case s.frames <- frame:
		default:
			s.stop()
		}
		return nil
	}
	return writeChatFrame(c.Writer, frame)
}
