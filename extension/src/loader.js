// Classic content script shim: MV3 content_scripts can't be ES modules, so dynamically import the real
// module graph from the extension origin (src/*.js must be in web_accessible_resources).
import(chrome.runtime.getURL('src/content.js'));
