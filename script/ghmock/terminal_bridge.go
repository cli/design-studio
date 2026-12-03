//go:build !windows

package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/creack/pty"
	"github.com/hinshun/vt10x"
)

// The master and control pipes stay outside the sandbox. The candidate only
// inherits the new session's slave as stdin/stdout/stderr. The harness
// supplies the same isolated environment as for a pipe invocation.
func cmdTerminal(args []string, stdin io.Reader, stdout, control io.Writer) error {
	sandbox := map[string]string{"darwin": "/usr/bin/sandbox-exec", "linux": "/usr/bin/bwrap"}[runtime.GOOS]
	if sandbox == "" || len(args) < 3 || args[0] != "--" || args[1] != sandbox {
		return newUsageError("terminal requires -- followed by the platform sandbox launcher and its arguments")
	}
	parent, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithTimeout(parent, 3*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, sandbox, args[2:]...)
	containCommand(cmd, true)
	master, err := startBridgeTerminal(cmd)
	if err != nil {
		return fmt.Errorf("starting sandboxed terminal: %w", err)
	}
	defer master.Close()
	keyboard := &lockedWriter{w: master}
	term := vt10x.New(vt10x.WithSize(terminalCols, terminalRows), vt10x.WithWriter(keyboard))
	events := json.NewEncoder(control)

	read := make(chan error, 1)
	go func() {
		// Parse answers terminal queries (e.g. survey's cursor-position request)
		// without mixing those answers into the recorded agent inputs.
		reader := bufio.NewReader(io.TeeReader(master, stdout))
		for {
			if err := term.Parse(reader); err != nil {
				if errors.Is(err, io.EOF) || errors.Is(err, syscall.EIO) {
					err = nil // Linux PTY masters report EIO when the slave closes.
				} else {
					cancel()
				}
				read <- err
				return
			}
		}
	}()
	lines := make(chan string)
	inputDone := make(chan error, 1)
	go func(send chan<- string) {
		defer close(send)
		input := bufio.NewScanner(stdin)
		input.Buffer(make([]byte, 8192), 8192)
		for input.Scan() {
			select {
			case send <- input.Text():
			case <-ctx.Done():
				return
			}
		}
		inputDone <- input.Err()
		cancel() // EOF also covers abrupt loss of the supervising agent process.
	}(lines)

	wait := make(chan error, 1)
	go func() { wait <- cmd.Wait() }()
	var waitErr, controlErr error
	// Serialize acknowledgements with exit: an answer that made the command
	// finish must be recorded before the supervisor sees its completion.
loop:
	for {
		select {
		case line, ok := <-lines:
			if !ok {
				lines = nil
			} else if err := bridgeControl(line, keyboard, term, events); err != nil {
				controlErr = err
				lines = nil
				cancel()
			}
		case waitErr = <-wait:
			break loop
		}
	}
	select {
	case err := <-read:
		if err != nil {
			return err
		}
	case <-time.After(time.Second):
		// A descendant retained the slave after the command exited.
		_ = cmd.Cancel()
		return errors.New("sandboxed terminal did not close")
	}
	select {
	case err := <-inputDone:
		if err != nil {
			return err
		}
	default:
	}
	if controlErr != nil {
		return controlErr
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return ctx.Err()
	}
	var exitErr *exec.ExitError
	if waitErr != nil && !errors.As(waitErr, &exitErr) && !errors.Is(waitErr, context.Canceled) {
		return waitErr
	}
	return events.Encode(struct {
		Exit   int    `json:"exit"`
		Screen string `json:"screen"`
	}{cmd.ProcessState.ExitCode(), screenText(term)})
}

func startBridgeTerminal(cmd *exec.Cmd) (*os.File, error) {
	size := &pty.Winsize{Cols: terminalCols, Rows: terminalRows}
	if runtime.GOOS != "darwin" {
		return pty.StartWithSize(cmd, size)
	}
	// Seatbelt checks termios operations even on an inherited descriptor. Bind
	// this grant to the freshly allocated slave, never a wildcard for host TTYs.
	master, slave, err := pty.Open()
	if err != nil {
		return nil, err
	}
	defer slave.Close()
	if err := pty.Setsize(master, size); err != nil {
		master.Close()
		return nil, err
	}
	cmd.Args = append([]string{cmd.Path, "-D", "TERMINAL_DEVICE=" + slave.Name()}, cmd.Args[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := cmd.Start(); err != nil {
		master.Close()
		return nil, err
	}
	return master, nil
}

func bridgeControl(line string, keyboard io.Writer, term vt10x.Terminal, events *json.Encoder) error {
	if line == "screen" {
		return events.Encode(map[string]string{"screen": screenText(term)})
	}
	keys, ok := strings.CutPrefix(line, "keys ")
	data, err := base64.StdEncoding.DecodeString(keys)
	if !ok || err != nil || len(data) == 0 || len(data) > 4096 {
		return errors.New("invalid terminal input record")
	}
	at := time.Now().UnixMilli()
	if _, err := keyboard.Write(data); err != nil {
		return err
	}
	return events.Encode(map[string]int64{"accepted": at})
}
