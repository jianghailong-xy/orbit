package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"time"
)

type qmpClient struct {
	conn net.Conn
	json *json.Decoder
}

type qmpError struct {
	Class string `json:"class"`
	Desc  string `json:"desc"`
}

func (e *qmpError) Error() string { return e.Class + ": " + e.Desc }

func dialQMP(ctx context.Context, path string) (*qmpClient, error) {
	conn, err := (&net.Dialer{}).DialContext(ctx, "unix", path)
	if err != nil {
		return nil, err
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Now()) })
	c := &qmpClient{conn: conn, json: json.NewDecoder(conn)}
	var greeting struct{ QMP json.RawMessage }
	if err = c.json.Decode(&greeting); err == nil && len(greeting.QMP) == 0 {
		err = errors.New("missing QMP greeting")
	}
	if err == nil {
		err = c.call("qmp_capabilities", nil, nil)
	}
	stop()
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	return c, nil
}

func (c *qmpClient) call(command string, arguments, result any) error {
	request := map[string]any{"execute": command}
	if arguments != nil {
		request["arguments"] = arguments
	}
	if err := json.NewEncoder(c.conn).Encode(request); err != nil {
		return fmt.Errorf("QMP %s: %w", command, err)
	}
	for {
		var reply struct {
			Return json.RawMessage `json:"return"`
			Error  *qmpError       `json:"error"`
			Event  string          `json:"event"`
		}
		if err := c.json.Decode(&reply); err != nil {
			return fmt.Errorf("QMP %s: %w", command, err)
		}
		if reply.Event != "" {
			continue
		}
		if reply.Error != nil {
			return fmt.Errorf("QMP %s: %w", command, reply.Error)
		}
		if result != nil {
			if len(reply.Return) == 0 {
				return fmt.Errorf("QMP %s: missing return value", command)
			}
			if err := json.Unmarshal(reply.Return, result); err != nil {
				return fmt.Errorf("QMP %s: %w", command, err)
			}
		}
		return nil
	}
}

type notOpenedError struct{ err error }

func (e *notOpenedError) Error() string {
	return e.err.Error() + "; QSD has no vol0 block node and no export was added"
}
func (e *notOpenedError) Unwrap() error { return e.err }

func openBlockDevice(ctx context.Context, control string, blockdev, export map[string]any) error {
	c, err := dialQMP(ctx, control)
	if err != nil {
		return err
	}
	defer c.conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = c.conn.SetDeadline(time.Now()) })
	defer stop()
	if err = c.call("blockdev-add", blockdev, nil); err != nil {
		var protocolError *qmpError
		if !errors.As(err, &protocolError) {
			return err
		}
		var nodes []struct {
			NodeName string `json:"node-name"`
		}
		if queryErr := c.call("query-named-block-nodes", nil, &nodes); queryErr != nil {
			return fmt.Errorf("%w; cannot prove the block device was not opened: %v", err, queryErr)
		}
		for _, node := range nodes {
			if node.NodeName == "vol0" {
				return fmt.Errorf("%w; vol0 exists after the failed open", err)
			}
		}
		return &notOpenedError{err}
	}
	return c.call("block-export-add", export, nil)
}
