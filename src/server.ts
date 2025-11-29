import { createConnection, TextDocuments, TextDocumentSyncKind, InitializeParams, DidChangeConfigurationNotification } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import * as path from 'path';
import * as fs from 'fs';
import { countTokensInText } from './tokenizer'; // 🆕 import tokenizer module

if (process.env.VSCODE_TEST !== 'true') {
  const connection = createConnection();
  const documents = new TextDocuments(TextDocument);
  let selectedFilePaths: Set<string> | null = null;

  let rootFolder = process.cwd();

  const TOKEN_MAX = 8192;

  function endsWithAny(s: string, ends: Array<string>): boolean {
    return ends.some(e => s.endsWith(e));
  }

  function countTokensInFile(filePath: string): { fileName: string; count: number } {
    const text = fs.readFileSync(filePath, 'utf8');
    const firstLine = text.split('\n')[0].trim();
    if (firstLine === '__gfx__') {
      return {
        fileName: path.basename(filePath), count: 0
      };
    }
    const count = countTokensInText(text);
    return { fileName: path.basename(filePath), count };
  }

  function sendTotalTokenStatus() {
    let diskCounts: { fileName: string; count: number }[] = [];

    if (selectedFilePaths && selectedFilePaths.size > 0) {
      diskCounts = [...selectedFilePaths].map(countTokensInFile);
    } else {
      const allFiles = fs.readdirSync(rootFolder)
        .filter(f => endsWithAny(f, fileExts))
        .map(f => path.resolve(path.join(rootFolder, f)))
        .filter(p => fs.statSync(p).isFile());

      diskCounts = allFiles.map(countTokensInFile);
    }

    const fileCounts: Record<string, number> = {};

    for (const { fileName, count } of diskCounts) {
      fileCounts[fileName] = count;
    }

    for (const doc of documents.all()) {
      const fsPath = path.resolve(new URL(doc.uri).pathname);
      const fileName = path.basename(fsPath);

      const usingSelection = selectedFilePaths !== null;
      const shouldInclude = !usingSelection || (selectedFilePaths !== null && selectedFilePaths.has(fsPath));

      if (shouldInclude && endsWithAny(fileName, fileExts)) {
        const text = doc.getText();
        const firstLine = text.split('\n')[0].trim();
        const count = firstLine === '__gfx__' ? 0 : countTokensInText(text);
        fileCounts[fileName] = count;
      }
    }

    const totalCount = Object.values(fileCounts).reduce((a, b) => a + b, 0);
    connection.sendNotification('pico8/tokenCount', {
      fileName: 'TOTAL',
      count: totalCount,
      max: TOKEN_MAX,
      remaining: TOKEN_MAX - totalCount,
      files: Object.entries(fileCounts).map(([file, count]) => ({ file, count }))
    });
  }

  let configurable: boolean = false;
  const defaultFileExts = [".p8", ".lua", ".p8lua"];
  let fileExts = defaultFileExts;
  let folderable: boolean = false;

  connection.onInitialize((params: InitializeParams) => {
    let caps = params.capabilities;
    configurable = !!(caps.workspace && !!caps.workspace.configuration);
    folderable = !!(caps.workspace && !!caps.workspace.workspaceFolders);
    if (params.rootUri) {
      rootFolder = new URL(params.rootUri).pathname;
    }

    return {
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        workspace: {
          workspaceFolders: folderable ? { supported: true, changeNotifications: true } : undefined,
          didChangeWatchedFiles: { dynamicRegistration: true }
        }
      }
    };
  });

  connection.onInitialized(() => {
    if (configurable) {
      connection.client.register(DidChangeConfigurationNotification.type, undefined);
    }
  });
  documents.onDidOpen(sendTotalTokenStatus);
  documents.onDidSave(sendTotalTokenStatus);
  documents.onDidChangeContent(sendTotalTokenStatus);
  connection.onDidChangeWatchedFiles(() => sendTotalTokenStatus());
  connection.onNotification('pico8/updateSelectedFiles', (paths: string[]) => {
    selectedFilePaths = new Set(paths.map(p => path.resolve(p)));
    sendTotalTokenStatus();
  });
  connection.onDidChangeConfiguration(async _change => {
    if (configurable) {
      const p8config = await connection.workspace.getConfiguration({
        section: "pico8"
      });
      if ("fileExtensions" in p8config) {
        const exts = p8config.fileExtensions;
        if (exts && Array.isArray(exts)) {
          if (exts.length === 0 || (typeof exts[0] === "string")) {
            fileExts = exts;
            return;
          }
        }
      }
      // otherwise, fall out and use the defaults
    }
    fileExts = defaultFileExts;
  });

  sendTotalTokenStatus();
  documents.listen(connection);
  connection.listen();
}
