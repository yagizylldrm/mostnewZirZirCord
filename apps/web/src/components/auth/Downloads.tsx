import { useEffect, useState } from 'react';
import { RELEASE_API_URL, RELEASES_URL, detectPlatform, downloadLinks } from '../../lib/downloads';

/** Installers for the other apps (web only). Until GitHub answers, the buttons open the releases page. */
export function Downloads() {
  const [links, setLinks] = useState(() => downloadLinks([]));
  const mine = detectPlatform(navigator.userAgent);
  useEffect(() => {
    let live = true;
    fetch(RELEASE_API_URL)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((release) => live && setLinks(downloadLinks(release.assets)))
      .catch(() => {}); // rate limit or offline: keep the releases page links
    return () => {
      live = false;
    };
  }, []);
  return (
    <nav className="desk-downloads" aria-label="Download ZirZirCord">
      <span className="desk-downloads__title">Get the app</span>
      {links.map((d) => (
        <a key={d.id} className={d.platform === mine ? 'desk-download is-mine' : 'desk-download'} href={d.href} rel="noreferrer">
          {d.label}
        </a>
      ))}
      <a className="desk-downloads__all" href={RELEASES_URL} target="_blank" rel="noreferrer">
        All downloads
      </a>
    </nav>
  );
}
