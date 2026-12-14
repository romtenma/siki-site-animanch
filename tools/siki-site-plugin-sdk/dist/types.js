"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.SITE_PLUGIN_API_VERSION = void 0;
// Contract between Siki and an external read-only site plugin (apiVersion 1).
// See docs/Site_Plugin_V1_Plan.md §5.

const SITE_PLUGIN_API_VERSION = exports.SITE_PLUGIN_API_VERSION = 1;

/**
 * `res` is the 1-based post number the URL points at. `postId` is the site's own id of
 * that post (Post.postId), for URLs that name a post by id rather than by number.
 */

/** Post numbers from..to, 1-based and inclusive. */

/** What a plugin can write, declared in package.json as siki.post. */

/** The images the post form accepts. Siki checks a file against these before posting. */

/** An operation on a post, such as reporting it. */

/** An attached file's content; plugins never see its path. */

/** What the user wrote in the post form. */

/**
 * count is the post's new count for that kind, when the site returns it; without it
 * Siki adds one to the count it shows.
 */

/**
 * What Siki tells the user after post.runAction: message (plain text) in a dialog, and
 * reload re-reads the thread. Without a message Siki says the operation was done.
 * Failures throw.
 */

/** A part of a multipart/form-data body. Names must be unique. */

/** The context the post functions receive. */

/**
 * A sign-in page for a site that serves readers only when signed in. Siki lists it in the
 * thread's login menu and opens it in its browser; the signed-in cookies then go with
 * ctx.fetch, as for built-in sites.
 */

/** siki.thread.window: keep only the newest rows of a very long thread. */

/** siki.thread: how the plugin reads threads. */