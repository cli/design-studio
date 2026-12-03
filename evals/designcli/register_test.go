package designcli

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/cli/cli/v2/pkg/cmdutil"
	"github.com/cli/cli/v2/pkg/httpmock"
	"github.com/cli/cli/v2/pkg/iostreams"
	"github.com/spf13/cobra"
	"github.com/stretchr/testify/require"
)

func TestRegister(t *testing.T) {
	for _, tt := range []struct {
		name string
		spec command
		err  string
	}{
		{"new group", command{Path: []string{"handoff", "create"}, Operation: "create"}, ""},
		{"do not replace an existing mutation", command{Path: []string{"issue", "edit"}, Operation: "update"}, "requires a trigger flag"},
		{"cannot extend an absent flag owner", command{Path: []string{"handoff", "edit"}, Operation: "update", Trigger: "priority"}, "nonexistent command"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			root := &cobra.Command{Use: "gh"}
			issue := &cobra.Command{Use: "issue"}
			issue.AddCommand(&cobra.Command{Use: "edit", RunE: func(*cobra.Command, []string) error { return nil }})
			root.AddCommand(issue)
			err := register(root, &cmdutil.Factory{}, tt.spec)
			if tt.err != "" {
				require.ErrorContains(t, err, tt.err)
				return
			}
			require.NoError(t, err)
			c, remaining, err := root.Find(tt.spec.Path)
			require.NoError(t, err)
			require.Empty(t, remaining)
			require.Equal(t, "gh handoff create", c.CommandPath())
		})
	}
}

func TestRun(t *testing.T) {
	t.Setenv("GH_REPO", "example.invalid/garden")
	for _, tt := range []struct {
		name string
		args []string
		want string
		err  string
	}{
		{"native operation remains in place", []string{"issue", "edit", "42"}, "native\n", ""},
		{"proposed option is independent of spelling", []string{"issue", "edit", "--priority=High", "--", "42"}, "High\n", ""},
		{"invalid value is not a successful write", []string{"issue", "edit", "42", "--priority", "purple"}, "", "must be one of"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ios, _, out, _ := iostreams.Test()
			reg := &httpmock.Registry{}
			t.Cleanup(func() { reg.Verify(t) })
			if tt.want == "High\n" {
				reg.Register(httpmock.REST("POST", "_design/execute"), func(r *http.Request) (*http.Response, error) {
					var body struct {
						Number int
						Values map[string]string
					}
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						return nil, err
					}
					require.Equal(t, 42, body.Number)
					require.Equal(t, "High", body.Values["priority"])
					return httpmock.StringResponse(`[{"number":42,"priority":"High"}]`)(r)
				})
			}
			f := &cmdutil.Factory{IOStreams: ios, HttpClient: func() (*http.Client, error) { return &http.Client{Transport: reg}, nil }}
			root := &cobra.Command{Use: "gh", SilenceErrors: true, SilenceUsage: true}
			group := &cobra.Command{Use: "issue"}
			group.AddCommand(&cobra.Command{Use: "edit", RunE: func(*cobra.Command, []string) error { _, err := out.WriteString("native\n"); return err }})
			root.AddCommand(group)
			spec := command{Path: []string{"issue", "edit"}, Operation: "update", Resource: "issues", Trigger: "priority", Output: "priority", Fields: []string{"priority"},
				Flags: []flagDef{{Name: "priority", Field: "priority", Choices: []string{"Normal", "High"}}}}
			require.NoError(t, register(root, f, spec))
			root.SetArgs(tt.args)
			err := root.Execute()
			if tt.err != "" {
				require.ErrorContains(t, err, tt.err)
			} else {
				require.NoError(t, err)
			}
			require.Equal(t, tt.want, out.String())
		})
	}
}
