package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

const (
	MiniMaxBaseURL = "https://api.minimax.cn/v1"
	MiniMaxM4      = "MiniMax-M4"
	MiniMaxFlash   = "MiniMax-M3.1-Flash"
)

var (
	errInvalid       = errors.New("invalid_input")
	errInvalidOutput = errors.New("invalid_model_output")
	errUnavailable   = errors.New("minimax_unavailable")
	errQuota         = errors.New("minimax_quota")
	errOffline       = errors.New("minimax_offline")
	errRate          = errors.New("minimax_rate_limited")
	errAuth          = errors.New("minimax_auth_failed")
	errUnknown       = errors.New("minimax_result_unknown")
)

type MiniMax struct {
	key    string
	client *http.Client
}

func NewMiniMax(key string) *MiniMax {
	return &MiniMax{key: key, client: &http.Client{
		Timeout:       90 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

type completion struct {
	Base struct {
		Status int `json:"status_code"`
	} `json:"base_resp"`
	Error   json.RawMessage `json:"error"`
	Choices []struct {
		Finish  string `json:"finish_reason"`
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
}

func decodeStrict(data []byte, target any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	dec.UseNumber()
	if err := dec.Decode(target); err != nil {
		return err
	}
	if dec.Decode(new(any)) != io.EOF {
		return errors.New("trailing data")
	}
	return nil
}

func (m *MiniMax) generate(ctx context.Context, model, prompt string, input any, limit int) (string, error) {
	if model != MiniMaxM4 && model != MiniMaxFlash {
		return "", errInvalid
	}
	data, err := json.Marshal(input)
	if err != nil {
		return "", errInvalid
	}
	payload, err := json.Marshal(map[string]any{
		"model": model, "stream": false, "reasoning_effort": "low", "max_completion_tokens": limit,
		"messages": []map[string]string{
			{"role": "system", "content": prompt},
			{"role": "user", "content": string(data)},
		},
	})
	if err != nil {
		return "", errInvalid
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, MiniMaxBaseURL+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return "", errUnavailable
	}
	req.Header.Set("Authorization", "Bearer "+m.key)
	req.Header.Set("Content-Type", "application/json")
	res, err := m.client.Do(req)
	if err != nil {
		var dial *net.OpError
		if errors.As(err, &dial) && dial.Op == "dial" {
			return "", errOffline
		}
		return "", errUnknown
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 401, 403:
		return "", errAuth
	case 402:
		return "", errQuota
	case 429:
		return "", errRate
	case 200:
	default:
		if res.StatusCode >= 500 || res.StatusCode == 408 {
			return "", errUnknown
		}
		return "", errUnavailable
	}
	const maxBytes = 2 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, maxBytes+1))
	if err != nil || len(body) > maxBytes {
		return "", errUnknown
	}
	var reply completion
	if json.Unmarshal(body, &reply) != nil {
		return "", errUnknown
	}
	switch reply.Base.Status {
	case 1002, 1039:
		return "", errRate
	case 1004, 2049:
		return "", errAuth
	case 1008:
		return "", errQuota
	}
	if reply.Base.Status != 0 || (len(reply.Error) > 0 && string(reply.Error) != "null") {
		return "", errUnavailable
	}
	if len(reply.Choices) != 1 {
		return "", errInvalidOutput
	}
	choice := reply.Choices[0]
	if choice.Finish == "length" {
		return "", errors.New("model_output_truncated")
	}
	if choice.Finish != "stop" {
		return "", errors.New("model_output_incomplete")
	}
	content := strings.TrimSpace(choice.Message.Content)
	if strings.HasPrefix(content, "<think>") {
		_, tail, found := strings.Cut(content, "</think>")
		if !found {
			return "", errInvalidOutput
		}
		content = strings.TrimSpace(tail)
	}
	if strings.Contains(content, "<think") || strings.Contains(content, "</think>") || content == "" {
		return "", errInvalidOutput
	}
	return content, nil
}

func unFence(content string) string {
	const fence = "```"
	if strings.HasPrefix(content, fence) && strings.HasSuffix(content, fence) {
		content = strings.TrimPrefix(content, fence)
		content = strings.TrimPrefix(content, "json")
		content = strings.TrimSuffix(content, fence)
	}
	return strings.TrimSpace(content)
}
