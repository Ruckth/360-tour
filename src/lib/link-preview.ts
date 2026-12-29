/** The plain card (name, logo, colours) used wherever there is no real photo to show. 1200×630. */
export const LINK_CARD = "/link-card.png";

/** A photo staff uploaded. Pictures shipped with the app and stock sites can't be shown as this place. */
export const isUploadedPhoto = (src: string) => src.startsWith("https://") && !src.startsWith("https://images.unsplash.com/");

/** The picture for a shared link to this villa. */
export const previewPicture = (images: readonly string[]) => images.find(isUploadedPhoto) ?? LINK_CARD;

/** Pictures taken out of the app. Villa rows saved earlier still name them. */
export const RETIRED_PICTURES: readonly string[] = ["/garden-image.webp", "/garden-image.jpg"];
