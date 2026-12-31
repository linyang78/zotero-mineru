function internalStoragePath(md) {
  if (md.libraryID !== Zotero.Libraries.userLibraryID || !sourceKey(md)
      || !/^(?!\.zotero)[^\\/:]+\.md$/i.test(md.attachmentFilename)) {
    throw new Error(tr('仅支持个人文库中的 MinerU Markdown。', 'Select a MinerU Markdown attachment in your personal library.'));
  }
  const dir = Zotero.Attachments.getStorageDirectory(md);
  if (dir.exists() && (!dir.isDirectory() || dir.isSymlink())) {
    throw new Error(tr('内部附件目录不安全。', 'Unsafe attachment storage directory.'));
  }
  return PathUtils.join(dir.path, md.attachmentFilename);
}

async function attachmentSwitch(md, newPath, internal, expectedOldPath = md.getFilePath(), verify) {
  const previousMode = md.attachmentLinkMode;
  const target = Zotero.File.pathToFile(newPath);
  const conflict = () => new Error(tr('附件或目标文件已改变，请重新预览。', 'The attachment or destination changed. Preview again.'));
  let changed = false;
  try {
    await Zotero.DB.executeTransaction(async () => {
      if (md.getFilePath() !== expectedOldPath || (verify && await verify() === false)) throw conflict();
      if (!/^[a-z]:[\\/].+\.md$/i.test(newPath) || !await fileVersion(newPath)
          || target.isSymlink() || target.parent.isSymlink() || md.hasChanged()
          || md.getFilePath() !== expectedOldPath || md.attachmentLinkMode !== previousMode) throw conflict();
      const storage = internalStoragePath(md);
      if (internal ? newPath !== storage : Zotero.getStorageDirectory().contains(target)) throw conflict();
      // Zotero's conversion helper replaces the item, and relinkAttachmentFile can move files.
      changed = true;
      md.attachmentLinkMode = internal ? Zotero.Attachments.LINK_MODE_IMPORTED_FILE : Zotero.Attachments.LINK_MODE_LINKED_FILE;
      md.attachmentPath = newPath;
      if (internal) {
        md.attachmentSyncedHash = null;
        md.attachmentSyncState = 'to_upload';
      }
      await md.save();
      if (await md.getFilePathAsync() !== newPath || md.isStoredFileAttachment() !== internal) throw conflict();
    });
  }
  catch (error) {
    if (changed) await md.reload(['primaryData'], true);
    throw error;
  }
}
