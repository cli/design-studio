package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"path/filepath"
	"runtime"
	"strings"
)

// cmdServe keeps a single response cursor for each operation throughout an
// agent trial. The harness controls its lifetime over stdin, not an API route
// the candidate could invoke to read its own answer key.
func cmdServe(args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	socket := flags.String("api-socket", "", "absolute Unix socket path inside a private directory")
	if err := flags.Parse(args); err != nil {
		return usageError{err}
	}
	if flags.NArg() != 0 || !filepath.IsAbs(*socket) || runtime.GOOS == "windows" {
		return newUsageError("serve requires --api-socket with an absolute Unix socket path")
	}
	st, err := openState()
	if err != nil {
		return err
	}
	chk := newChecker(stderr)
	chk.preload()
	if missing := chk.unavailable(); len(missing) > 0 {
		return errors.New(strings.Join(missing, "; "))
	}
	srv, err := listenServer("unix", *socket, st, chk, nil, nil)
	if err != nil {
		return err
	}
	defer srv.close()
	out := json.NewEncoder(stdout)
	if err := out.Encode(map[string]any{"ready": true, "schemas": chk.schemaFiles()}); err != nil {
		return err
	}
	input := bufio.NewScanner(stdin)
	for input.Scan() {
		if input.Text() != "requests" {
			return errors.New("unknown serve control message")
		}
		srv.mu.Lock()
		requests := srv.requests
		srv.requests = nil
		srv.mu.Unlock()
		if requests == nil {
			requests = []loggedRequest{}
		}
		if err := out.Encode(requests); err != nil {
			return err
		}
	}
	return input.Err()
}
