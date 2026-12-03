// Package designcli installs only public design declarations into an eval build.
package designcli

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"

	"github.com/cli/cli/v2/internal/ghrepo"
	"github.com/cli/cli/v2/pkg/cmdutil"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

type flagDef struct {
	Name, Short, Field, Help, Type, Prompt string
	Required                               bool
	Choices                                []string
}

type command struct {
	Path, Fields                                      []string
	Description, Resource, Operation, Trigger, Output string
	Flags                                             []flagDef
}

// Install adds the proposed commands before native argument parsing.
// The Implementation binary is built without this package.
func Install(root *cobra.Command, f *cmdutil.Factory) error {
	data, err := os.ReadFile(os.Getenv("GH_DESIGN_COMMANDS"))
	if err != nil {
		return err
	}
	var commands []command
	if err := json.Unmarshal(data, &commands); err != nil {
		return err
	}
	for _, c := range commands {
		if err := register(root, f, c); err != nil {
			return err
		}
	}
	return nil
}

func register(root *cobra.Command, f *cmdutil.Factory, c command) error {
	if len(c.Path) < 2 {
		return errors.New("design commands need a group and subcommand")
	}
	parent := root
	for _, name := range c.Path[:len(c.Path)-1] {
		i := slices.IndexFunc(parent.Commands(), func(cmd *cobra.Command) bool { return cmd.Name() == name })
		if i >= 0 {
			parent = parent.Commands()[i]
		} else {
			group := &cobra.Command{Use: name, Short: "Work with " + name}
			if parent == root {
				group.GroupID = "core"
				group.PersistentFlags().StringP("repo", "R", "", "Select another repository using OWNER/REPO format")
			}
			parent.AddCommand(group)
			parent = group
		}
	}
	name := c.Path[len(c.Path)-1]
	var cmd *cobra.Command
	for _, child := range parent.Commands() {
		if child.Name() == name {
			cmd = child
			break
		}
	}
	args := cobra.NoArgs
	use := name
	if c.Operation == "view" || c.Operation == "update" || c.Operation == "delete" {
		args = cobra.ExactArgs(1)
		use += " <number>"
	}
	var exporter cmdutil.Exporter
	if cmd == nil {
		if c.Trigger != "" {
			return fmt.Errorf("trigger on nonexistent command %s", name)
		}
		cmd = &cobra.Command{Use: use, Short: c.Description, Args: args}
		parent.AddCommand(cmd)
		if c.Operation == "view" || c.Operation == "list" {
			cmdutil.AddJSONFlags(cmd, &exporter, slices.Clone(c.Fields))
		}
	} else if c.Trigger == "" {
		if cmd.RunE == nil || (c.Operation != "view" && c.Operation != "list") || cmd.Flags().Lookup("json") == nil {
			return fmt.Errorf("extending existing command %s requires a trigger flag or new JSON fields", cmd.CommandPath())
		}
		return extendProjection(cmd, f, c)
	}
	for _, flag := range c.Flags {
		if cmd.Flags().Lookup(flag.Name) != nil {
			continue // Preserve existing flag type, aliases and validation.
		}
		if flag.Short != "" && cmd.Flags().ShorthandLookup(flag.Short) != nil {
			return fmt.Errorf("shorthand %s already exists on %s", flag.Short, cmd.CommandPath())
		}
		switch flag.Type {
		case "boolean":
			cmd.Flags().BoolP(flag.Name, flag.Short, false, flag.Help)
		case "integer":
			cmd.Flags().IntP(flag.Name, flag.Short, 0, flag.Help)
		default:
			cmd.Flags().StringP(flag.Name, flag.Short, "", flag.Help)
		}
	}
	original := cmd.RunE
	cmd.RunE = func(cmd *cobra.Command, argv []string) error {
		if original != nil && !cmd.Flags().Changed(c.Trigger) {
			return original(cmd, argv)
		}
		if err := args(cmd, argv); err != nil {
			return err
		}
		values := map[string]any{}
		for _, flag := range c.Flags {
			opt := cmd.Flags().Lookup(flag.Name)
			if !opt.Changed && flag.Prompt != "" && f.IOStreams.CanPrompt() {
				var value string
				var err error
				switch {
				case len(flag.Choices) > 0:
					var index int
					index, err = f.Prompter.Select(flag.Prompt, "", flag.Choices)
					if err == nil {
						value = flag.Choices[index]
					}
				case flag.Type == "boolean":
					var yes bool
					yes, err = f.Prompter.Confirm(flag.Prompt, false)
					value = strconv.FormatBool(yes)
				default:
					value, err = f.Prompter.Input(flag.Prompt, "")
				}
				if err != nil {
					return err
				}
				if err := cmd.Flags().Set(flag.Name, value); err != nil {
					return err
				}
			}
			if !opt.Changed {
				if flag.Required {
					return fmt.Errorf("--%s is required", flag.Name)
				}
				continue
			}
			if len(flag.Choices) > 0 && !slices.Contains(flag.Choices, opt.Value.String()) {
				return fmt.Errorf("--%s must be one of %s", flag.Name, strings.Join(flag.Choices, ", "))
			}
			if flag.Field != "" {
				value := any(opt.Value.String())
				var err error
				switch flag.Type {
				case "integer":
					value, err = strconv.Atoi(opt.Value.String())
				case "boolean":
					value, err = strconv.ParseBool(opt.Value.String())
				}
				if err != nil {
					return err
				}
				values[flag.Field] = value
			}
		}
		var number int
		if len(argv) == 1 {
			var err error
			if number, err = strconv.Atoi(argv[0]); err != nil || number <= 0 {
				return errors.New("expected a positive resource number")
			}
		}
		var unmodeled []string
		if original != nil {
			cmd.Flags().Visit(func(flag *pflag.Flag) {
				if flag.Name != "repo" && !slices.ContainsFunc(c.Flags, func(f flagDef) bool { return f.Name == flag.Name }) {
					unmodeled = append(unmodeled, flag.Name)
				}
			})
		}
		rows, err := execute(cmd, f, c, number, values, unmodeled)
		if err != nil {
			return err
		}
		if c.Operation != "list" && len(rows) != 1 {
			return errors.New("expected one design result")
		}
		if exporter != nil {
			selected := make([]map[string]any, len(rows))
			for i, row := range rows {
				selected[i] = map[string]any{}
				for _, field := range exporter.Fields() {
					selected[i][field] = row[field]
				}
			}
			if c.Operation == "list" {
				return exporter.Write(f.IOStreams, selected)
			}
			return exporter.Write(f.IOStreams, selected[0])
		}
		field := c.Output
		if field == "" {
			field = "number"
		}
		for _, row := range rows {
			if value, ok := row[field]; ok && value != nil {
				if _, err := fmt.Fprintln(f.IOStreams.Out, value); err != nil {
					return err
				}
			} else {
				return fmt.Errorf("no modeled output for field %s", field)
			}
		}
		return nil
	}

	return nil
}

func execute(cmd *cobra.Command, f *cmdutil.Factory, c command, number int, values map[string]any, unmodeled []string) ([]map[string]any, error) {
	client, err := f.HttpClient()
	if err != nil {
		return nil, err
	}
	target := os.Getenv("GH_REPO")
	if repo := cmd.Flags().Lookup("repo"); repo != nil && repo.Changed {
		target = repo.Value.String()
	}
	repo, err := ghrepo.FromFullNameWithHost(target, "github.com")
	if err != nil {
		return nil, err
	}
	if repo.RepoHost() != "github.com" {
		return nil, errors.New("the local fixture is on github.com")
	}
	body, err := json.Marshal(map[string]any{"resource": c.Resource, "operation": c.Operation, "number": number, "values": values, "repository": ghrepo.FullName(repo), "unmodeled": unmodeled})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(cmd.Context(), http.MethodPost, "https://api.github.com/_design/execute", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		message, err := io.ReadAll(io.LimitReader(res.Body, 4096))
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("design operation failed (%d): %s", res.StatusCode, strings.TrimSpace(string(message)))
	}
	var rows []map[string]any
	decoder := json.NewDecoder(res.Body)
	decoder.UseNumber()
	err = decoder.Decode(&rows)
	return rows, err
}
