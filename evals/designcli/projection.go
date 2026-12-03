package designcli

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/cli/cli/v2/pkg/cmdutil"
	"github.com/cli/cli/v2/pkg/iostreams"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

// Keep native selection, filtering and JSON shapes. Join the new fields only
// after the real reader has identified the rows, before applying jq or templates.
func extendProjection(cmd *cobra.Command, f *cmdutil.Factory, spec command) error {
	base := strings.Split(cmd.Annotations["help:json-fields"], ",")
	if !slices.Contains(base, "number") || len(spec.Flags) != 0 {
		return fmt.Errorf("a JSON projection on %s requires numbered records and no extra flags", cmd.CommandPath())
	}
	extra := slices.DeleteFunc(slices.Clone(spec.Fields), func(field string) bool { return slices.Contains(base, field) })
	if len(extra) == 0 {
		return fmt.Errorf("no new JSON fields on %s; use the existing command directly", cmd.CommandPath())
	}
	var exporter cmdutil.Exporter
	format := &cobra.Command{Use: cmd.Name()}
	cmdutil.AddJSONFlags(format, &exporter, slices.Concat(base, extra))
	cmd.Annotations["help:json-fields"] = format.Annotations["help:json-fields"]
	flagError := cmd.FlagErrorFunc()
	cmd.SetFlagErrorFunc(func(c *cobra.Command, err error) error {
		if err.Error() == "flag needs an argument: --json" {
			return format.FlagErrorFunc()(format, err)
		}
		return flagError(c, err)
	})
	before, original := cmd.PreRunE, cmd.RunE
	cmd.PreRunE = func(c *cobra.Command, args []string) error {
		fields, err := c.Flags().GetStringSlice("json")
		if err != nil {
			return err
		}
		if slices.ContainsFunc(fields, func(field string) bool { return slices.Contains(extra, field) }) {
			flags := []string{"--json=" + strings.Join(fields, ",")}
			for _, name := range []string{"jq", "template"} {
				opt := c.Flags().Lookup(name)
				if opt.Changed {
					flags = append(flags, "--"+name+"="+opt.Value.String())
					if err := opt.Value.Set(""); err != nil {
						return err
					}
				}
			}
			if err := format.ParseFlags(flags); err != nil {
				return err
			}
			if err := format.PreRunE(format, args); err != nil {
				return err
			}
			selected := slices.DeleteFunc(slices.Clone(fields), func(field string) bool { return slices.Contains(extra, field) })
			if !slices.Contains(selected, "number") {
				selected = append(selected, "number")
			}
			if err := c.Flags().Lookup("json").Value.(pflag.SliceValue).Replace(selected); err != nil {
				return err
			}
		}
		return before(c, args)
	}
	cmd.RunE = func(c *cobra.Command, args []string) error {
		if exporter == nil {
			return original(c, args)
		}
		list := spec.Operation == "list"
		rows, err := captureRows(f.IOStreams, list, func() error { return original(c, args) })
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return exporter.Write(f.IOStreams, rows)
		}
		ids := make([]int, len(rows))
		for i, row := range rows {
			ids[i], err = strconv.Atoi(fmt.Sprint(row["number"]))
			if err != nil {
				return fmt.Errorf("native reader returned no record number: %w", err)
			}
		}
		modeled, err := execute(c, f, spec, ids[0], nil, nil)
		if err != nil {
			return err
		}
		byNumber := make(map[string]map[string]any, len(modeled))
		for _, row := range modeled {
			byNumber[fmt.Sprint(row["number"])] = row
		}
		for i, row := range rows {
			fields, ok := byNumber[strconv.Itoa(ids[i])]
			if !ok {
				return fmt.Errorf("no design record for native result %d", ids[i])
			}
			for _, key := range exporter.Fields() {
				if slices.Contains(extra, key) {
					row[key] = fields[key]
				}
			}
			if !slices.Contains(exporter.Fields(), "number") {
				delete(row, "number")
			}
		}
		if !list {
			return exporter.Write(f.IOStreams, rows[0])
		}
		return exporter.Write(f.IOStreams, rows)
	}
	return nil
}

type captureBuffer struct{ bytes.Buffer }

func (*captureBuffer) Fd() uintptr { return ^uintptr(0) }

func captureRows(ios *iostreams.IOStreams, list bool, run func() error) ([]map[string]any, error) {
	var out captureBuffer
	writer, color, tty := ios.Out, ios.ColorEnabled(), ios.IsStdoutTTY()
	ios.Out = &out
	ios.SetColorEnabled(false)
	ios.SetStdoutTTY(false)
	defer func() {
		ios.Out = writer
		ios.SetColorEnabled(color)
		ios.SetStdoutTTY(tty)
	}()
	if err := run(); err != nil {
		return nil, err
	}
	dec := json.NewDecoder(&out)
	dec.UseNumber()
	var rows []map[string]any
	if !list {
		var row map[string]any
		if err := dec.Decode(&row); err != nil {
			return nil, err
		}
		return []map[string]any{row}, nil
	}
	err := dec.Decode(&rows)
	return rows, err
}
