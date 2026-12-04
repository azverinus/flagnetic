package flags

import (
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/flags"
)

// A page cut here starts where the database's keyset condition would: keys
// and names in byte order, the most recent change first, ties by key.
func TestACursorPrecedesTheFlagsAfterItInTheSortsOrder(t *testing.T) {
	at := time.Date(2026, time.March, 1, 12, 0, 0, 0, time.UTC)
	c := FlagCursor{Key: "m_key", Name: "Middle", UpdatedAt: at}
	flag := func(key, name string, updated time.Time) flags.Flag {
		return flags.Flag{Key: key, Name: name, UpdatedAt: updated}
	}
	for _, tc := range []struct {
		name string
		sort FlagSort
		f    flags.Flag
		want bool
	}{
		{"a later key", SortByKey, flag("n_key", "Any", at), true},
		{"an earlier key", SortByKey, flag("a_key", "Any", at), false},
		{"the cursor's own key", SortByKey, flag("m_key", "Any", at), false},
		{"capitals before lower case", SortByKey, flag("Z_key", "Any", at), false},
		{"a later name", SortByName, flag("a_key", "Nothing", at), true},
		{"an earlier name", SortByName, flag("z_key", "Alpha", at), false},
		{"the same name, a later key", SortByName, flag("n_key", "Middle", at), true},
		{"the same name, an earlier key", SortByName, flag("a_key", "Middle", at), false},
		{"an older change", SortByUpdated, flag("a_key", "Any", at.Add(-time.Microsecond)), true},
		{"a newer change", SortByUpdated, flag("z_key", "Any", at.Add(time.Microsecond)), false},
		{"the same change, an earlier key", SortByUpdated, flag("a_key", "Any", at), true},
		{"the same change, a later key", SortByUpdated, flag("z_key", "Any", at), false},
	} {
		if got := c.precedes(tc.sort, tc.f); got != tc.want {
			t.Errorf("%s: precedes = %v, want %v", tc.name, got, tc.want)
		}
	}
}
