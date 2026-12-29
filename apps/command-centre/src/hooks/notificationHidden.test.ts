import { describe, expect, it } from "vitest";
import { notificationText } from "./notificationText";

describe("the hidden notice", () => {
  const title = "Hidden notification";
  const body = "This notice is about a hidden folder. Open MordomoOS on the computer to read it.";
  const message = { messageKey: "notification.hidden", messageParams: null };

  it("C11 reads in Portuguese in pt-BR and as the server wrote it in English", () => {
    expect(notificationText(title, body, "pt-BR", message)).toEqual({
      title: "Aviso oculto",
      body: "Este aviso é sobre uma pasta oculta. Abra o MordomoOS no computador para ler.",
    });
    expect(notificationText(title, body, "en", message)).toEqual({ title, body });
  });
});
