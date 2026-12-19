(function() {
  'use strict';

  // Set to your Cloudflare R2 public URL (e.g. 'https://pub-xxxx.r2.dev/') to serve HLS from R2.
  // Leave empty ('') to serve HLS from the same origin (local / Cloudflare Pages / Workers Static Assets).
  window.VIDEO_CDN_BASE = window.VIDEO_CDN_BASE || '';

  const nativeLoad = HTMLMediaElement.prototype.load;
  const nativePlay = HTMLMediaElement.prototype.play;
  const nativePause = HTMLMediaElement.prototype.pause;

  function getBase() {
    const base = String(window.VIDEO_CDN_BASE || '').trim();
    if (!base) return '';
    return base.endsWith('/') ? base : base + '/';
  }

  function resolveHlsUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed || /^blob:/i.test(trimmed)) return '';

    const hlsMatch = /(assets\/videos\/hls\/(furgiv-[a-z0-9-]+)\/master\.m3u8)(?:\?.*)?$/i.exec(trimmed);
    if (hlsMatch) {
      return getBase() + hlsMatch[1];
    }

    const mp4Match = /assets\/videos\/(furgiv-(?:loop|loop-v1|full|full-120s))\.mp4(?:\?.*)?$/i.exec(trimmed);
    if (mp4Match) {
      return getBase() + 'assets/videos/hls/' + mp4Match[1] + '/master.m3u8';
    }

    return '';
  }

  function deriveFallbackMp4() {
    return '';
  }

  const durationCache = new Map();

  function detach(video, clearMedia) {
    if (!video) return;
    if (video._hls) {
      try {
        video._hls.destroy();
      } catch (e) {}
    }
    if (video.srcObject) {
      video.srcObject = null;
    }
    if (/^blob:/i.test(video.getAttribute('src') || '')) {
      video.removeAttribute('src');
    }
    if (clearMedia) {
      const source = video.querySelector('source');
      const prevSourceSrc = source ? source.getAttribute('src') : null;
      if (source && prevSourceSrc) source.removeAttribute('src');
      video.removeAttribute('src');
      try { nativeLoad.call(video); } catch (e) {}
      if (source && prevSourceSrc) source.setAttribute('src', prevSourceSrc);
    }
    video._hls = null;
    video._hlsUrl = '';
    video._hlsLoading = false;
    video._hlsPausedLoad = false;
    video._hlsWantPlay = false;
    video._hlsRetries = 0;
  }

  function pauseLoad(video) {
    if (!video || !video._hls) return;
    video._hlsWantPlay = false;
    video._hlsLoading = false;
    video._hlsPausedLoad = true;
    try {
      video._hls.stopLoad();
    } catch (e) {}
  }

  function resumeLoad(video) {
    if (!video || !video._hls) return;
    if (!video._hlsPausedLoad) return;
    video._hlsPausedLoad = false;
    video._hlsLoading = true;
    try {
      video._hls.startLoad();
    } catch (e) {}
  }

  function getLevelIndex(levels, wantHighest) {
    if (!levels || !levels.length) return -1;
    let chosenIdx = 0;
    let chosenScore = (levels[0].height || 0) * 1e9 + (levels[0].bitrate || 0);
    for (let i = 1; i < levels.length; i++) {
      const score = (levels[i].height || 0) * 1e9 + (levels[i].bitrate || 0);
      if (wantHighest ? score > chosenScore : score < chosenScore) {
        chosenScore = score;
        chosenIdx = i;
      }
    }
    return chosenIdx;
  }

  function getDuration(rawUrl) {
    const hlsUrl = resolveHlsUrl(rawUrl);
    if (!hlsUrl) return Promise.resolve(0);
    if (durationCache.has(hlsUrl)) {
      return Promise.resolve(durationCache.get(hlsUrl));
    }
    if (typeof fetch !== 'function') return Promise.resolve(0);

    return fetch(hlsUrl)
      .then(function(r) { return r.ok ? r.text() : ''; })
      .then(function(masterTxt) {
        if (!masterTxt) return 0;
        const lines = masterTxt.split(/\r?\n/);
        let bestBw = Infinity;
        let bestUri = '';
        let pendingBw = 0;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          if (!line) continue;
          if (line.indexOf('#EXT-X-STREAM-INF:') === 0) {
            const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
            pendingBw = bwMatch ? parseInt(bwMatch[1], 10) : Infinity;
          } else if (line[0] !== '#') {
            if (pendingBw < bestBw || !bestUri) {
              bestBw = pendingBw;
              bestUri = line;
            }
            pendingBw = Infinity;
          }
        }
        if (!bestUri) return 0;
        const plUrl = new URL(bestUri, new URL(hlsUrl, window.location.href)).href;
        return fetch(plUrl).then(function(r) { return r.ok ? r.text() : ''; });
      })
      .then(function(plTxt) {
        if (!plTxt) return 0;
        let total = 0;
        const re = /#EXTINF:([0-9.]+)/g;
        let m;
        while ((m = re.exec(plTxt)) !== null) total += parseFloat(m[1]);
        if (total > 0) durationCache.set(hlsUrl, total);
        return total;
      })
      .catch(function() { return 0; });
  }

  function isLightweightVideo(video) {
    return (
      video.preload === 'metadata' ||
      video.classList.contains('preview-video') ||
      video.classList.contains('player-video-poster') ||
      !video.isConnected
    );
  }

  function isMobileViewport() {
    return (window.innerWidth || document.documentElement.clientWidth || 1024) <= 767;
  }

  function attach(video, hlsUrl, fallbackMp4) {
    if (!video || !hlsUrl) return;

    if (video._hls && video._hlsUrl === hlsUrl) {
      if (video._hlsWantPlay || video.autoplay || video.getAttribute('preload') !== 'none') {
        resumeLoad(video);
      }
      return;
    }

    detach(video, false);
    video.crossOrigin = 'anonymous';

    if (!video.isConnected && video.preload === 'metadata') {
      video._hlsUrl = hlsUrl;
      getDuration(hlsUrl).then(function(total) {
        if (video._hlsUrl !== hlsUrl || !total) return;
        try {
          Object.defineProperty(video, 'duration', { value: total, configurable: true });
        } catch (e) {}
        video.dispatchEvent(new Event('loadedmetadata'));
      });
      return;
    }

    if (window.Hls && window.Hls.isSupported()) {
      const lightweight = isLightweightVideo(video);
      const mobile = isMobileViewport();
      const useLow = lightweight || mobile;
      const isFullVideo = /furgiv-full/i.test(hlsUrl);
      const config = {
        enableWorker: true,
        autoStartLoad: false,
        capLevelToPlayerSize: useLow,
        maxBufferLength: lightweight ? 4 : (mobile ? 4 : (isFullVideo ? 8 : 6)),
        maxMaxBufferLength: lightweight ? 6 : (mobile ? 8 : (isFullVideo ? 14 : 10)),
        backBufferLength: lightweight ? 2 : 4,
        abrEwmaDefaultEstimate: useLow ? 2500000 : 15000000
      };

      const hls = new window.Hls(config);
      video._hls = hls;
      video._hlsUrl = hlsUrl;
      video._hlsLoading = true;
      video._hlsPausedLoad = false;
      video._hlsRetries = 0;
      if (video.autoplay) {
        video._hlsWantPlay = true;
      }

      hls.on(window.Hls.Events.MEDIA_ATTACHED, function() {
        if (video._hls !== hls) return;
        hls.loadSource(hlsUrl);
      });

      hls.on(window.Hls.Events.MANIFEST_PARSED, function() {
        if (video._hls !== hls) return;
        const levels = hls.levels || [];
        if (levels.length) {
          const targetIdx = getLevelIndex(levels, !useLow);
          if (targetIdx >= 0) {
            hls.startLevel = targetIdx;
            hls.currentLevel = targetIdx;
            hls.nextLevel = targetIdx;
            if (useLow) {
              hls.autoLevelCapping = targetIdx;
            }
          }
        }
        video._hlsLoading = false;
        if (!video._hlsPausedLoad && (video._hlsWantPlay || video.autoplay || video.getAttribute('preload') !== 'none')) {
          try {
            hls.startLoad(-1);
          } catch (e) {}
        } else {
          video._hlsPausedLoad = true;
        }
        if (video._hlsWantPlay || video.autoplay) {
          nativePlay.call(video).catch(function() {});
        }
      });

      hls.on(window.Hls.Events.ERROR, function(event, data) {
        if (video._hls !== hls || !data || !data.fatal) return;
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && video._hlsRetries < 2) {
          video._hlsRetries++;
          hls.startLoad();
        } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && video._hlsRetries < 2) {
          video._hlsRetries++;
          hls.recoverMediaError();
        } else {
          const fb = fallbackMp4 || '';
          detach(video, false);
          if (fb) {
            const source = video.querySelector('source');
            if (source) {
              source.src = fb;
              source.type = 'video/mp4';
            } else {
              video.src = fb;
            }
            nativeLoad.call(video);
          }
        }
      });

      hls.attachMedia(video);
      return;
    }

    if (video.canPlayType && video.canPlayType('application/vnd.apple.mpegurl')) {
      video._hlsUrl = hlsUrl;
      video.src = hlsUrl;
      nativeLoad.call(video);
      if (video._hlsWantPlay || video.autoplay) {
        nativePlay.call(video).catch(function() {});
      }
      return;
    }

    if (fallbackMp4) {
      video.src = fallbackMp4;
      nativeLoad.call(video);
    }
  }

  HTMLMediaElement.prototype.load = function() {
    if (this instanceof HTMLVideoElement) {
      const source = this.querySelector('source');
      const srcAttr = this.getAttribute('src') || '';
      const rawUrl =
        (source && source.getAttribute('src')) ||
        (!/^blob:/i.test(srcAttr) ? srcAttr : '') ||
        this.getAttribute('data-hls-src') ||
        '';
      const hlsUrl = resolveHlsUrl(rawUrl);
      if (hlsUrl) {
        const wantPlay = this._hlsWantPlay || this.autoplay;
        attach(this, hlsUrl, deriveFallbackMp4(rawUrl));
        if (wantPlay) {
          this._hlsWantPlay = true;
          resumeLoad(this);
        }
        return;
      }
      detach(this, false);
    }
    return nativeLoad.call(this);
  };

  HTMLMediaElement.prototype.play = function() {
    if (this instanceof HTMLVideoElement && this._hls) {
      this._hlsWantPlay = true;
      if (this._hlsPausedLoad) {
        resumeLoad(this);
      }
      if (this._hlsLoading) {
        return Promise.resolve();
      }
    }
    return nativePlay.call(this);
  };

  HTMLMediaElement.prototype.pause = function() {
    if (this instanceof HTMLVideoElement) {
      this._hlsWantPlay = false;
    }
    return nativePause.call(this);
  };

  function initVideos() {
    document.querySelectorAll('video[data-hls-src]').forEach(function(video) {
      if (video.getAttribute('preload') !== 'none' || video.autoplay) {
        const hlsSrc = video.getAttribute('data-hls-src') || '';
        const source = video.querySelector('source');
        if (source) {
          source.src = hlsSrc;
        }
        if (video.autoplay) {
          video._hlsWantPlay = true;
        }
        video.load();
      }
    });
  }

  window.ProjectAppHls = {
    attach: attach,
    detach: detach,
    pauseLoad: pauseLoad,
    resumeLoad: resumeLoad,
    getDuration: getDuration,
    resolveHlsUrl: resolveHlsUrl,
    initVideos: initVideos
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVideos, { once: true });
  } else {
    initVideos();
  }
})();
