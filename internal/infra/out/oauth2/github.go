package oauth2

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"

	appidentity "github.com/azverinus/flagnetic/internal/app/identity"
	"github.com/azverinus/flagnetic/internal/domain/identity"
)

const (
	// maxGitHubItems is how many organizations, teams and addresses are read of
	// an account, each; GitHub answers no more at once.
	maxGitHubItems = 100
	// maxGitHubPages is how many pages a list is followed for: GitHub may answer
	// fewer items than asked for and name a next page.
	maxGitHubPages = 10
)

type gitHubEmail struct {
	Email    string `json:"email"`
	Primary  bool   `json:"primary"`
	Verified bool   `json:"verified"`
}

type gitHubOrganization struct {
	Login string `json:"login"`
}

type gitHubTeam struct {
	Slug         string             `json:"slug"`
	Organization gitHubOrganization `json:"organization"`
}

// gitHubAccount returns claims, read of GitHub's user, with the person's
// organizations and teams as their groups, and the addresses of their account:
// the user holds neither, only an address the person chose to show. GitHub
// answers each under the user's address. No version of the API is asked for:
// GitHub then answers the oldest it supports, where a version named here would
// end every sign-in of this release on the day GitHub retires it.
func (c *Client) gitHubAccount(ctx context.Context, user, authorization string, claims identity.VerifiedClaims) (identity.VerifiedClaims, []identity.Address, error) {
	refuse := func(what string, err error) (identity.VerifiedClaims, []identity.Address, error) {
		return identity.VerifiedClaims{}, nil, fmt.Errorf("%w: reading the %s: %w", appidentity.ErrIDPFailed, what, err)
	}
	emails, err := gitHubList[gitHubEmail](ctx, c, user+"/emails", authorization)
	if err != nil {
		return refuse("addresses", err)
	}
	addresses := make([]identity.Address, len(emails))
	for i, e := range emails {
		if e.Email == "" {
			return refuse("addresses", errors.New("one has no email"))
		}
		addresses[i] = identity.Address(e)
	}
	organizations, err := gitHubList[gitHubOrganization](ctx, c, user+"/orgs", authorization)
	if err != nil {
		return refuse("organizations", err)
	}
	teams, err := gitHubList[gitHubTeam](ctx, c, user+"/teams", authorization)
	if err != nil {
		return refuse("teams", err)
	}
	claims.Groups, claims.HasGroups = make([]string, 0, len(organizations)+len(teams)), true
	for _, o := range organizations {
		if o.Login == "" {
			return refuse("organizations", errors.New("one has no login"))
		}
		claims.Groups = append(claims.Groups, o.Login)
	}
	for _, t := range teams {
		if t.Slug == "" || t.Organization.Login == "" {
			return refuse("teams", errors.New("one has no slug or no organization"))
		}
		claims.Groups = append(claims.Groups, t.Organization.Login+"/"+t.Slug)
	}
	return claims, addresses, nil
}

// gitHubList reads the list at address, page by page, up to maxGitHubItems. An
// answer that is not a list is an error, never an empty one.
func gitHubList[T any](ctx context.Context, c *Client, address, authorization string) ([]T, error) {
	items, next := []T{}, fmt.Sprintf("%s?per_page=%d", address, maxGitHubItems)
	for range maxGitHubPages {
		var page []T
		header, err := c.get(ctx, next, authorization, &page)
		if err != nil {
			return nil, err
		}
		if page == nil {
			return nil, errors.New("the answer is not a list")
		}
		items = append(items, page...)
		if len(items) >= maxGitHubItems {
			return items[:maxGitHubItems], nil
		}
		if next, err = nextPage(header, address); err != nil {
			return nil, err
		}
		if next == "" {
			return items, nil
		}
	}
	return nil, fmt.Errorf("the list goes on after %d pages", maxGitHubPages)
}

var nextLink = regexp.MustCompile(`<([^<>]*)>\s*;[^,<>]*\brel="next"`)

// nextPage returns the address of the page after the one answered with header,
// empty when it was the last. The access token is sent there, so it must be on
// the host of address.
func nextPage(header http.Header, address string) (string, error) {
	link := nextLink.FindStringSubmatch(header.Get("Link"))
	if link == nil {
		return "", nil
	}
	first, err := url.Parse(address)
	if err != nil {
		return "", err
	}
	next, err := url.Parse(link[1])
	if err != nil {
		return "", errors.New("the next page has no valid address")
	}
	if next.Scheme != first.Scheme || next.Host != first.Host {
		return "", errors.New("the next page is on another host")
	}
	return next.String(), nil
}
