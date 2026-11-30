import { createRequire } from "node:module";
import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";

const require = createRequire(import.meta.url);
const tailwindConfig = require("./tailwind.config.cjs");

export default {
  plugins: [tailwindcss(tailwindConfig), autoprefixer()],
};
