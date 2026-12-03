package main

import (
	"context"
	"fmt"
	"io"
	"os/exec"
)

func cmdTerminal([]string, io.Reader, io.Writer, io.Writer) error {
	return fmt.Errorf("terminal mode is not supported on Windows")
}

func runInTerminal(context.Context, *exec.Cmd, []string) (terminalRun, error) {
	return terminalRun{}, fmt.Errorf("terminal mode is not supported on Windows")
}
