// Plain module: imported by pages and by the unit tests (node --test), so keep it free of React and Next imports.
export const site = {
  name: "{{APP_NAME}}",
  tagline: "Coming soon.",
};

export function pageTitle(section) {
  return section ? `${section} · ${site.name}` : site.name;
}
