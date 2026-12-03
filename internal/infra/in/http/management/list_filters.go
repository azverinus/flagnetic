package management

import (
	"fmt"

	openapi_types "github.com/oapi-codegen/runtime/types"

	flaghttp "github.com/azverinus/flagnetic/internal/infra/in/http"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// maxFilterValues is how many values one list filter takes, so that every
// array a list query binds stays small whatever a client sends.
const maxFilterValues = 50

// filterValues returns the values given for the list filter name, refusing
// more than maxFilterValues, and, when valid is set, a value it does not
// accept, named with the values accepted. An empty value of a filter without
// valid is left out, as the filter given once and empty filters nothing.
func filterValues[S ~[]T, T ~string](name string, given *S, valid func(T) bool, accepted string) ([]T, error) {
	if given == nil {
		return nil, nil
	}
	if len(*given) > maxFilterValues {
		return nil, flaghttp.InvalidRequest(fmt.Sprintf("%s takes at most %d values", name, maxFilterValues))
	}
	out := make([]T, 0, len(*given))
	for _, v := range *given {
		if valid != nil && !valid(v) {
			return nil, flaghttp.InvalidRequest(fmt.Sprintf("%s must be one of %s, not %q", name, accepted, string(v)))
		}
		if v != "" {
			out = append(out, v)
		}
	}
	return out, nil
}

// filterIDs returns the identifiers given for the list filter name, refusing
// more than maxFilterValues.
func filterIDs[E any, S ~[]openapi_types.UUID](name string, given *S) ([]id.Of[E], error) {
	if given == nil {
		return nil, nil
	}
	if len(*given) > maxFilterValues {
		return nil, flaghttp.InvalidRequest(fmt.Sprintf("%s takes at most %d values", name, maxFilterValues))
	}
	out := make([]id.Of[E], len(*given))
	for i, u := range *given {
		out[i] = id.FromBytes[E](u)
	}
	return out, nil
}
