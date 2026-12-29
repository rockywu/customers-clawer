package control

import (
	"errors"
	"net/http"

	bolt "go.etcd.io/bbolt"
)

const (
	inboxPath         = v2 + "/inbox"
	inboxLeasePrefix  = "inbox-lease/"
	inboxTicketPrefix = "inbox-ticket/"
)

type inboxLease struct {
	Purpose, Account, User, Session, Device, TicketHash string
	Until                                               int64
}

func (s *Server) claimInbox(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Account string `json:"account"`
	}
	s.withDevice(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		ss, err := s.authorize(b, r, &d, now, true)
		if err != nil {
			return nil, err
		}
		row, err := activePlatformAccount(b, ss.User, "douyin", in.Account)
		if err != nil {
			return nil, err
		}
		key := inboxLeasePrefix + digest([]byte(row.Platform+"/"+row.Owner))
		var previous inboxLease
		if err := load(b, key, &previous); err == nil {
			if now < previous.Until && (previous.Device != d.id || previous.User != ss.User) {
				return nil, problem{409, "inbox_in_use"}
			}
			if err := b.Delete([]byte(inboxTicketPrefix + previous.TicketHash)); err != nil {
				return nil, err
			}
		} else if !errors.Is(err, missing) {
			return nil, err
		}
		ticket := newID()
		lease := inboxLease{
			Purpose: "inbox", Account: in.Account, User: ss.User, Session: ss.Session, Device: d.id,
			TicketHash: digest([]byte(ticket)), Until: min(now+leaseSeconds, ss.GrantUntil),
		}
		if err := save(b, key, lease); err != nil {
			return nil, err
		}
		if err := save(b, inboxTicketPrefix+lease.TicketHash, key); err != nil {
			return nil, err
		}
		return map[string]any{"ticket": ticket, "leaseMs": (lease.Until - now) * 1000}, nil
	})
}

func (s *Server) changeInboxLease(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Ticket string `json:"ticket"`
	}
	release := r.URL.Path == inboxPath+"/release"
	s.withDevice(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		ss, err := s.authorize(b, r, &d, now, true)
		if err != nil {
			return nil, err
		}
		if !validID(in.Ticket) {
			return nil, bad
		}
		hash := digest([]byte(in.Ticket))
		index := inboxTicketPrefix + hash
		var key string
		var lease inboxLease
		err = load(b, index, &key)
		if err == nil {
			err = load(b, key, &lease)
		}
		if err != nil && !errors.Is(err, missing) {
			return nil, err
		}
		owned := err == nil && lease.Purpose == "inbox" && lease.TicketHash == hash &&
			lease.Device == d.id && lease.User == ss.User && lease.Session == ss.Session
		if release {
			if owned {
				if err := b.Delete([]byte(key)); err != nil {
					return nil, err
				}
				if err := b.Delete([]byte(index)); err != nil {
					return nil, err
				}
			}
			return map[string]bool{"ok": true}, nil
		}
		if !owned || now >= lease.Until {
			return nil, denied
		}
		if err := checkPlatformAccount(b, ss.User, "douyin", lease.Account); err != nil {
			return nil, err
		}
		lease.Until = min(now+leaseSeconds, ss.GrantUntil)
		return map[string]int64{"leaseMs": (lease.Until - now) * 1000}, save(b, key, lease)
	})
}
