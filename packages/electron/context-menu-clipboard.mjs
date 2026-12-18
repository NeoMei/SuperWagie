export const createCopyLinkMenuHook = ({ clipboard, ClipboardItem, onError }) => (defaultActions, properties) => {
  // electron-context-menu 4.1.2 returns the item already in its template.
  // Replace only its handler so ordering, visibility and live labels stay intact.
  defaultActions.copyLink().click = async () => {
    try {
      if (ClipboardItem) {
        await clipboard.write([
          new ClipboardItem({
            'text/plain': properties.linkURL,
            'electron application/bookmark': {
              title: properties.linkText,
              url: properties.linkURL,
            },
          }),
        ]);
      } else {
        // Electron 43 keeps the object-shaped clipboard API on macOS 12.
        await clipboard.write({ text: properties.linkURL, bookmark: properties.linkText });
      }
    } catch {
      // Clipboard payloads and native error messages can contain private URLs.
      onError();
    }
  };
  return [];
};

export const contextMenuItems = {
  showSaveImageAs: true,
  showCopyImage: true,
  showCopyLink: true,
  showPasteAndMatchStyle: true,
};

export const createPasteAndMatchStyleMenuHook = () => (defaultActions, properties, win) => {
  // electron-context-menu 4.1.2 does not ship a built-in pasteAndMatchStyle item;
  // once upgraded to v5+, defaultActions.pasteAndMatchStyle is present and handled via contextMenuItems.
  if (defaultActions.pasteAndMatchStyle || !properties.isEditable) return [];
  return [{
    id: 'pasteAndMatchStyle',
    label: 'Paste and &Match Style',
    enabled: Boolean(properties.editFlags?.canPaste),
    visible: true,
    click() {
      const target = win?.webContents ?? win;
      target?.pasteAndMatchStyle?.();
    },
  }];
};
