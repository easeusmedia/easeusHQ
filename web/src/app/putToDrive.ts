// Straight to Google, with the one-time address the server just made for
// this file. XHR rather than fetch because it reports progress, and someone
// sending a few hundred megabytes deserves to see it move. Resolves with the
// new file's id in Drive, where Google lets the page read it (the upload was
// started for this site: lib/drive resumableUploadUrl's origin).
export const putToDrive = (url: string, file: File, onProgress: (fraction: number) => void) =>
  new Promise<string | null>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 400) return reject(new Error(`${file.name} (${xhr.status})`));
      try {
        resolve(JSON.parse(xhr.responseText).id ?? null);
      } catch {
        resolve(null);
      }
    };
    xhr.onerror = () => reject(new Error(`${file.name} couldn't be uploaded`));
    xhr.send(file);
  });
