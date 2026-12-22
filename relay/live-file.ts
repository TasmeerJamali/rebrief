import { comparable, type Book } from './ledger';

type OpenPicker = (options: object) => Promise<FileSystemFileHandle[]>;
const picker = (window as Window & { showOpenFilePicker?: OpenPicker }).showOpenFilePicker;
export const canWatch = typeof picker === 'function';
export type Watch = { handle: FileSystemFileHandle; text: string; book?: Book };
export async function readNote(handle: FileSystemFileHandle) {
  const file = await handle.getFile();
  if (!/\.(md|txt)$/i.test(file.name) || file.size > 80000)
    throw Error('Choose a Markdown or text file up to 20,000 characters.');
  const text = comparable(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
  if (!text || text.length > 20000 || text.includes('\0'))
    throw Error('Choose a nonempty UTF-8 note up to 20,000 characters.');
  return text;
}
export async function chooseFile(): Promise<Watch> {
  if (!picker) throw Error('Open this page in desktop Chrome to watch a local file.');
  const [handle] = await picker.call(window, {
    multiple: false,
    types: [
      { description: 'Decision note', accept: { 'text/plain': ['.txt'], 'text/markdown': ['.md'] } },
    ],
  });
  if (!handle) throw Error('No file selected.');
  return { handle, text: await readNote(handle) };
}
export async function currentFile(watch: Watch) {
  const text = await readNote(watch.handle);
  if (text !== watch.text)
    throw Error('The file changed on disk. Reopen it and review the new wording.');
  return watch.book;
}
