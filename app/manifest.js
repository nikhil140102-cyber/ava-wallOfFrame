// Lets phones "install" Wall of Frames on the home screen with its own icon and colours.
export default function manifest() {
  return {
    name: "Wall of Frames",
    short_name: "Wall of Frames",
    description: "AvadheshCo's wall for thank-yous, badges and memories.",
    start_url: "/home",
    scope: "/",
    display: "standalone",
    background_color: "#0f1633",
    theme_color: "#1d2b7a",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
