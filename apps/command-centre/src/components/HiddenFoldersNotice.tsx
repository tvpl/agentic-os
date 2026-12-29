/**
 * Said on a paired device while folders are hidden from it: its lists and panels are not the whole picture. No count,
 * which would tell what the hidden folders hold.
 */
import { useHiddenNotice } from "../hiddenNotice";
import { useT } from "../i18n";

export default function HiddenFoldersNotice() {
  const t = useT();
  if (!useHiddenNotice()) return null;
  return (
    <p className="hidden-folders-note" role="status">
      {t("hidden.notice")}
    </p>
  );
}
