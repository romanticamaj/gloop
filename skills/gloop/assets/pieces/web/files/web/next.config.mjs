import { readFileSync } from "node:fs";
import { previewProblem } from "./scripts/deploy-rules.mjs";

// A preview build that would talk to the production backend stops here (rules: deploy.config.json, "previews").
const rules = JSON.parse(readFileSync(new URL("./deploy.config.json", import.meta.url), "utf8"));
const problem = previewProblem(process.env, rules);
if (problem) throw new Error(problem);

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
};

export default nextConfig;
