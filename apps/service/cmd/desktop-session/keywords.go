package main

import (
	"encoding/json"
	"errors"
)

var keywordConflict = errors.New("keyword statistics attempt changed")

func (c *client) keywords(in command, reply fields) error {
	if in.Op == "sync_keywords" {
		var out json.RawMessage
		if err := c.request("/keywords", nil, &out); err != nil {
			return err
		}
		reply["keywords"] = out
		return nil
	}
	if !validID(in.AcquisitionID) || !validID(in.AttemptID) || len(in.Terms) < 1 || len(in.Terms) > 5 {
		return invalid
	}
	var out struct{ OK bool }
	err := c.request("/acquisitions/"+in.AcquisitionID+"/keywords", fields{"attemptId": in.AttemptID, "terms": in.Terms}, &out)
	if err == keywordConflict {
		reply["discarded"] = true
		return nil
	}
	if err != nil {
		return err
	}
	if !out.OK {
		return invalid
	}
	reply["accepted"] = true
	return nil
}
