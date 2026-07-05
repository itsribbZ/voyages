export function personalizeTemplate(
  template: string,
  variables: Record<string, string>
): string {
  let result = template;

  // Handle missing top_song — rewrite the sentence naturally, no awkward quotes
  if (!variables.top_song) {
    result = result.replace(
      /I've been listening to "\{top_song\}" and your sound immediately stood out[^.]*\./i,
      "I came across your page and saw potential for sync placement and publishing opportunities."
    );
    result = result.replace(/"\{top_song\}"/g, "your music");
    result = result.replace(/\{top_song\}/g, "your music");
  }

  for (const [key, value] of Object.entries(variables)) {
    result = result.replace(new RegExp(`\\{${key}\\}`, "g"), value);
  }

  // Clean up double spaces from empty replacements
  result = result.replace(/  +/g, " ");
  return result;
}
