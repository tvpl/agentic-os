/**
 * A missing value reads "Required" in a validation error, as the API has always answered it. A schema's own message
 * still wins.
 */
import { z } from "zod";

z.config({
  customError: (issue) =>
    issue.code === "invalid_type" && issue.input === undefined ? "Required" : undefined,
});
