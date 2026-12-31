import { useRef, useState } from "react";
import type { Profile } from "../../contracts";
import type { FinanceCommands } from "../types";
import { ProfilePhotoDialog } from "./ProfilePhotoDialog";

/** The photo dialog of Perfil and Dados pessoais. Closing it gives the focus back to `button`. */
export function usePhotoEditor(
  profile: Profile,
  commands: FinanceCommands,
  showNotice: (message: string, kind?: "success" | "error") => void,
) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const dialog = open && (
    <ProfilePhotoDialog
      profile={profile}
      onClose={() => {
        setOpen(false);
        requestAnimationFrame(() => button.current?.focus());
      }}
      onSave={async (photo) => {
        // Only the photo: the panel may still show an older name.
        await commands.saveProfile(undefined, photo);
        await commands.refresh();
        showNotice(photo ? "Foto atualizada." : "Foto removida.");
      }}
    />
  );
  return { button, open: () => setOpen(true), dialog };
}
