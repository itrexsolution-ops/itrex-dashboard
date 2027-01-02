// Staging-only renderer for an already-authorized private lesson row.
// Never infer access from the URL; the server must filter the row and SharePoint must enforce file access.
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function player(lesson, privateMedia, config){
  let checked;
  if(privateMedia && String(privateMedia.lesson_id)===String(lesson.id) && privateMedia.provider==='sharepoint') {
    try {
      const base=new URL(config.directory); const u=new URL(privateMedia.open_url);
      const safePart=p=>{const s=decodeURIComponent(p);if(!s||s==='.'||s==='..'||/[\/\\\x00-\x1f]/.test(s))throw new Error('invalid path');return s;};
      const path=url=>url.pathname.split('/').filter(Boolean).map(safePart);
      const folder=path(base), target=path(u);
      if(base.protocol==='https:'&&base.hostname.endsWith('.sharepoint.com')&&!base.port&&!base.username&&!base.password && (folder[0]==='sites'||folder[0]==='personal') && folder.length>=4 &&
         u.protocol==='https:'&&u.origin===base.origin&&!u.username&&!u.password&&!u.search&&!u.hash &&
         target.length>folder.length&&folder.every((p,i)=>p===target[i])&&/\.(mp4|m4v|mov|m4a|mp3|wav|webm|pdf|docx?|txt|md|xlsx?|pptx?)$/i.test(target.at(-1))) checked=u.href;
    }catch(_){}
  }
  if(checked){const doc=/\.(pdf|docx?|txt|md|xlsx?|pptx?)$/i.test(checked);return `<a class="btn" href="${esc(checked)}" target="_blank" rel="noopener noreferrer">${doc?"Dokument öffnen ↗":"In SharePoint abspielen ↗"}</a><p class="note">${doc?"Öffnet das Dokument in SharePoint. Du brauchst Zugriff auf die Datei.":"Öffnet den Microsoft-Player. Du brauchst Zugriff auf die Datei."}</p>`;}
  if(lesson.drive_id)return `<div class="player"><iframe title="Kursvideo" src="https://drive.google.com/file/d/${encodeURIComponent(lesson.drive_id)}/preview" allow="autoplay; fullscreen" allowfullscreen></iframe></div><p class="note">Melde dich bei Google mit dem Konto an, das Zugriff auf das Video hat.</p>`;
  return '<p class="note">Kein Video verknüpft.</p>';
}
