package main

import "errors"

func inboxErrorCode(status int, reason string) string {
	switch {
	case status == 403 && reason == "account_paused":
		return "account_paused"
	case status == 409 && reason == "inbox_in_use":
		return "inbox_in_use"
	case status >= 500:
		return "network_interrupted"
	default:
		return "authorization_lost"
	}
}

func (c *client) inbox(in command, reply fields) error {
	path := "/inbox/claim"
	payload := fields{"account": in.Account}
	if in.Op != "inbox_claim" {
		if !validID(in.Ticket) {
			return errors.New("authorization_lost")
		}
		path = "/inbox/" + in.Op[len("inbox_"):]
		payload = fields{"ticket": in.Ticket}
	} else if !validID(in.Account) {
		return errors.New("authorization_lost")
	}
	var out struct {
		Ticket  string
		LeaseMs int64
		OK      bool
	}
	if err := c.request(path, payload, &out); err != nil {
		return err
	}
	if in.Op == "inbox_release" && out.OK {
		reply["ok"] = true
		return nil
	}
	if in.Op == "inbox_release" || (in.Op == "inbox_claim" && !validID(out.Ticket)) || out.LeaseMs <= 1000 || out.LeaseMs > 90000 {
		if in.Op == "inbox_claim" && validID(out.Ticket) {
			_ = c.request("/inbox/release", fields{"ticket": out.Ticket}, &fields{})
		}
		return errors.New("authorization_lost")
	}
	if in.Op == "inbox_claim" {
		reply["ticket"] = out.Ticket
	}
	reply["leaseMs"] = out.LeaseMs - 1000
	return nil
}
