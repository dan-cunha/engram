import { configSection, deepFreeze } from "./paths.mjs";

export const PREPARE_DEFAULTS = deepFreeze({ max_torch_chars: 1800, max_torch_lines: 15, fit_check_headroom_chars: 1200, cut_threshold_tokens: 110000 });

export const prepareConfig = configSection({ key: "prepare", defaults: PREPARE_DEFAULTS });
