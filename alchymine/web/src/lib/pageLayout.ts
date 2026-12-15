export const publicPages: readonly string[] = [
  "/",
  "/purpose",
  "/guides",
  "/blueprint-example",
  "/about",
  "/pricing",
  "/privacy",
];

/** Keep public articles and the exercise readable in the server HTML. */
export function isPublicPage(pathname: string) {
  return publicPages.includes(pathname) || pathname.startsWith("/guides/");
}

/** These pages provide their own header and have no app sidebar. */
export function isStandalonePage(pathname: string) {
  return (
    isPublicPage(pathname) ||
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    [
      "/login",
      "/signup",
      "/forgot-password",
      "/reset-password",
      "/discover/intake",
      "/discover/assessment",
    ].includes(pathname)
  );
}
