// JavaScript for Automation. Des URL de fichiers, jamais une commande créée avec les noms du lot.
ObjC.import('AppKit');
function run(argv) {
  const items = $.NSMutableArray.alloc.init;
  for (const file of argv) items.addObject($.NSURL.fileURLWithPath(file));
  if (!argv.length) throw Error('Paquet vide');
  const board = $.NSPasteboard.generalPasteboard;
  board.clearContents;
  if (!board.writeObjects(items)) throw Error('Échec de la copie');
  const read = board.readObjectsForClassesOptions([$.NSURL], $({}));
  if (!read || Number(read.count) !== argv.length) throw Error('Copie incomplète');
}
