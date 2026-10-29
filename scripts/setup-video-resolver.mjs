import { createHash } from 'node:crypto';
import { mkdir, writeFile, chmod, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

async function get(url) {
 const response=await fetch(url,{signal:AbortSignal.timeout(120000),headers:{'User-Agent':'Longdao-Resolver-Setup'}});
 if(!response.ok)throw new Error('Download failed: HTTP '+response.status);
 return response;
}
const assets={win32:{x64:'yt-dlp.exe',arm64:'yt-dlp_arm64.exe'},linux:{x64:'yt-dlp_linux',arm64:'yt-dlp_linux_aarch64'},darwin:{x64:'yt-dlp_macos',arm64:'yt-dlp_macos'}};
try {
 const asset=assets[process.platform]?.[process.arch];
 if(!asset)throw new Error('Unsupported platform. Set YT_DLP_PATH to an installed yt-dlp executable.');
 const release=await (await get('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest')).json();
 const download=release.assets.find(item=>item.name===asset);
 const checksums=release.assets.find(item=>item.name==='SHA2-256SUMS');
 if(!download||!checksums)throw new Error('Official release is missing binary or SHA256 checksums');
 const sums=await (await get(checksums.browser_download_url)).text();
 const expected=sums.split(/\r?\n/).map(line=>line.trim().split(/\s+/)).find(parts=>parts[1]?.replace(/^\*/,'')===asset)?.[0];
 if(!/^[a-f0-9]{64}$/i.test(expected??''))throw new Error('Missing binary checksum');
 const bytes=Buffer.from(await (await get(download.browser_download_url)).arrayBuffer());
 if(createHash('sha256').update(bytes).digest('hex')!==expected.toLowerCase())throw new Error('Binary checksum mismatch');
 const directory=new URL('../.local/tools/',import.meta.url);
 await mkdir(directory,{recursive:true});
 const target=new URL(process.platform==='win32'?'yt-dlp.exe':'yt-dlp',directory);
 const temporary=new URL(target.href+'.tmp');
 await writeFile(temporary,bytes);await chmod(temporary,0o755);await rename(temporary,target);
 console.log('Installed yt-dlp '+release.tag_name+' (SHA256 verified): '+fileURLToPath(target));
} catch(error) { console.error(error.message);process.exitCode=1; }
