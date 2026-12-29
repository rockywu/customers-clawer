package main

import "testing"

func TestInboxLeaseErrors(t *testing.T) {
	for _, test := range []struct {
		status int
		code   string
		want   string
	}{
		{403, "account_paused", "account_paused"},
		{409, "inbox_in_use", "inbox_in_use"},
		{401, "unauthorized", "authorization_lost"},
		{403, "invalid_grant", "authorization_lost"},
		{404, "not_found", "authorization_lost"},
		{503, "unavailable", "network_interrupted"},
	} {
		if got := inboxErrorCode(test.status, test.code); got != test.want {
			t.Errorf("status %d: got %q, want %q", test.status, got, test.want)
		}
	}
}
