import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_LIB_DIR = dirname(fileURLToPath(import.meta.url));
