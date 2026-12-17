/* ==========================================================================
   Shared Site Interactions: Lenis Smooth Scroll, Nav, Accessible Modals, Toast
   ========================================================================== */
(() => {
  'use strict';

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const header = document.getElementById('site-header');
  const scrollProgressEl = document.getElementById('scroll-progress');

  // --------------------------------------------------------------------------
  // 1. Lenis Smooth Scroll (Shared across all pages)
  // --------------------------------------------------------------------------
  let lenis = null;

  function updateScrollChrome() {
    const y = window.scrollY || document.documentElement.scrollTop;
    const maxScroll = document.documentElement.scrollHeight - document.documentElement.clientHeight;
    const pct = maxScroll > 0 ? (y / maxScroll) * 100 : 0;

    if (scrollProgressEl) {
      scrollProgressEl.style.width = `${pct.toFixed(2)}%`;
    }
    if (header && !header.classList.contains('is-solid')) {
      header.classList.toggle('is-scrolled', y > 36);
    }
  }

  if (!prefersReducedMotion && typeof Lenis !== 'undefined') {
    lenis = new Lenis({
      duration: 1.2,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      orientation: 'vertical',
      gestureOrientation: 'vertical',
      smoothWheel: true,
      wheelMultiplier: 0.9,
      touchMultiplier: 1.4,
      infinite: false,
    });
    lenis.on('scroll', updateScrollChrome);
    window.__lenis = lenis;
  } else {
    window.addEventListener('scroll', updateScrollChrome, { passive: true });
  }

  // If page doesn't have hero-sequence RAF loop, drive Lenis RAF here
  if (!document.getElementById('sequence-canvas') && lenis) {
    function rafLoop(time) {
      lenis.raf(time);
      requestAnimationFrame(rafLoop);
    }
    requestAnimationFrame(rafLoop);
  }

  updateScrollChrome();

  // --------------------------------------------------------------------------
  // 2. Smooth Anchor Scrolling & Mobile Navigation Drawer
  // --------------------------------------------------------------------------
  const mobileBtn = document.getElementById('mobile-menu-btn');
  const mobileMenu = document.getElementById('mobile-menu');

  function setMobileMenu(open) {
    if (!mobileBtn || !mobileMenu) return;
    mobileMenu.hidden = !open;
    mobileBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  if (mobileBtn && mobileMenu) {
    mobileBtn.addEventListener('click', () => {
      const isOpen = mobileMenu.hidden;
      setMobileMenu(isOpen);
    });
  }

  document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
    anchor.addEventListener('click', (e) => {
      const href = anchor.getAttribute('href');
      if (!href || href === '#') return;
      const target = document.querySelector(href);
      if (!target) return;

      e.preventDefault();
      setMobileMenu(false);

      if (lenis) {
        lenis.scrollTo(target, {
          offset: href === '#hero' ? 0 : -76,
          duration: 1.1,
        });
      } else {
        const y = target.getBoundingClientRect().top + window.scrollY - (href === '#hero' ? 0 : 76);
        window.scrollTo({ top: y, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
      }
    });
  });

  // Highlight "Achievements" nav link when viewing or scrolled to #certifications on about.html
  function setAchievementsActive(isCert) {
    document.querySelectorAll('a[href="about.html"]').forEach((el) => {
      if (el.closest('header')) el.classList.toggle('is-active', !isCert);
    });
    document.querySelectorAll('a[href="about.html#certifications"]').forEach((el) => {
      if (el.closest('header')) el.classList.toggle('is-active', isCert);
    });
  }

  function syncAchievementsNavState() {
    const certSection = document.getElementById('certifications');
    if (!certSection) return;
    setAchievementsActive(window.location.hash === '#certifications');
  }

  const certSectionEl = document.getElementById('certifications');
  if (certSectionEl && 'IntersectionObserver' in window) {
    const certObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          setAchievementsActive(entry.isIntersecting);
        });
      },
      { rootMargin: '-35% 0px -45% 0px' }
    );
    certObserver.observe(certSectionEl);
  }

  document.querySelectorAll('a[href="about.html#certifications"]').forEach((anchor) => {
    anchor.addEventListener('click', (e) => {
      const certSection = document.getElementById('certifications');
      if (!certSection) return;
      e.preventDefault();
      setMobileMenu(false);
      history.replaceState(null, '', '#certifications');
      setAchievementsActive(true);
      if (lenis) {
        lenis.scrollTo(certSection, { offset: -76, duration: 1.1 });
      } else {
        const y = certSection.getBoundingClientRect().top + window.scrollY - 76;
        window.scrollTo({ top: y, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
      }
    });
  });

  window.addEventListener('hashchange', syncAchievementsNavState);
  syncAchievementsNavState();

  // --------------------------------------------------------------------------
  // 3. Scroll-Reveal Observer & Direct Anchor Reveal
  // --------------------------------------------------------------------------
  const revealEls = document.querySelectorAll('.reveal');

  function revealHashSection() {
    const hash = window.location.hash;
    if (!hash || hash === '#') return;
    let target = null;
    try {
      target = document.querySelector(hash);
    } catch {
      target = null;
    }
    if (!target) return;
    if (target.classList.contains('reveal')) target.classList.add('is-visible');
    target.querySelectorAll('.reveal').forEach((el) => el.classList.add('is-visible'));
  }

  if (!prefersReducedMotion && 'IntersectionObserver' in window && revealEls.length) {
    const revealObs = new IntersectionObserver(
      (entries, observer) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.01, rootMargin: '0px 0px -10px 0px' }
    );
    revealEls.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight && rect.bottom > 0) {
        el.classList.add('is-visible');
      } else {
        revealObs.observe(el);
      }
    });
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }

  revealHashSection();
  window.addEventListener('hashchange', revealHashSection);

  // --------------------------------------------------------------------------
  // 4. Accessible Modals (Resume & Lightbox) with Focus Trap & Restoration
  // --------------------------------------------------------------------------
  let lastFocusedEl = null;
  let activeDialogEl = null;

  function isSafeMediaOrLinkUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith('//')) return false;
    if (/^https?:\/\//i.test(trimmed)) return true;
    if (/^(assets\/|\/api\/cert-image\?)/i.test(trimmed) && !trimmed.includes('..')) return true;
    return false;
  }

  function getFocusableElements(container) {
    if (!container) return [];
    const selector = [
      'a[href]',
      'button:not([disabled])',
      'input:not([disabled]):not([type="hidden"])',
      'textarea:not([disabled])',
      'select:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(', ');
    return Array.from(container.querySelectorAll(selector)).filter((node) => {
      if (node.hidden || node.closest('[hidden]')) return false;
      const style = window.getComputedStyle(node);
      return style.display !== 'none' && style.visibility !== 'hidden' && node.getClientRects().length > 0;
    });
  }

  function openDialog(el) {
    if (!el) return;
    lastFocusedEl = document.activeElement;
    activeDialogEl = el;
    el.hidden = false;
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    if (lenis) lenis.stop();
    const focusables = getFocusableElements(el);
    const focusTarget = focusables[0] || el;
    if (focusTarget && typeof focusTarget.focus === 'function') {
      focusTarget.focus();
    }
  }

  function closeDialog(el) {
    if (!el || el.hidden) return;
    el.hidden = true;
    if (activeDialogEl === el) activeDialogEl = null;
    if (lenis) lenis.start();
    if (lastFocusedEl && typeof lastFocusedEl.focus === 'function') {
      lastFocusedEl.focus();
      lastFocusedEl = null;
    }
  }

  const resumeModal = document.getElementById('resume-modal');
  const resumeBtns = document.querySelectorAll('[data-open-resume]');
  const resumeCloseBtn = document.getElementById('resume-close-btn');
  const resumePrintBtn = document.getElementById('resume-print-btn');

  window.openResumeModal = () => openDialog(resumeModal);
  window.closeResumeModal = () => closeDialog(resumeModal);

  resumeBtns.forEach((btn) => btn.addEventListener('click', window.openResumeModal));
  if (resumeCloseBtn) resumeCloseBtn.addEventListener('click', window.closeResumeModal);
  if (resumeModal) {
    resumeModal.addEventListener('click', (e) => {
      if (e.target === resumeModal) window.closeResumeModal();
    });
  }

  if (resumePrintBtn) {
    resumePrintBtn.addEventListener('click', () => {
      document.body.classList.add('printing-resume');
      const cleanup = () => document.body.classList.remove('printing-resume');
      window.addEventListener('afterprint', cleanup, { once: true });
      window.print();
      setTimeout(cleanup, 1500);
    });
  }

  const lightboxEl = document.getElementById('lightbox');
  const lightboxCloseBtn = document.getElementById('lightbox-close-btn');

  window.openLightbox = (src, caption, externalUrl) => {
    const img = document.getElementById('lightbox-img');
    const cap = document.getElementById('lightbox-caption');
    const extLink = document.getElementById('lightbox-external');
    if (!lightboxEl || !img) return;
    if (!isSafeMediaOrLinkUrl(src)) return;
    img.src = src.trim();
    img.alt = caption || 'Expanded visual';
    if (cap) cap.textContent = caption || '';
    if (extLink) {
      if (isSafeMediaOrLinkUrl(externalUrl)) {
        extLink.href = externalUrl.trim();
        extLink.hidden = false;
      } else {
        extLink.removeAttribute('href');
        extLink.hidden = true;
      }
    }
    openDialog(lightboxEl);
  };

  window.closeLightbox = () => {
    const img = document.getElementById('lightbox-img');
    const extLink = document.getElementById('lightbox-external');
    closeDialog(lightboxEl);
    if (img) {
      img.removeAttribute('src');
      img.alt = '';
    }
    if (extLink) {
      extLink.removeAttribute('href');
      extLink.hidden = true;
    }
  };

  if (lightboxCloseBtn) lightboxCloseBtn.addEventListener('click', window.closeLightbox);
  if (lightboxEl) {
    lightboxEl.addEventListener('click', (e) => {
      if (e.target === lightboxEl) window.closeLightbox();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && activeDialogEl && !activeDialogEl.hidden) {
      const focusables = getFocusableElements(activeDialogEl);
      if (!focusables.length) {
        e.preventDefault();
        activeDialogEl.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !activeDialogEl.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !activeDialogEl.contains(active)) {
        e.preventDefault();
        first.focus();
      }
      return;
    }

    if (e.key === 'Escape') {
      setMobileMenu(false);
      window.closeResumeModal();
      window.closeLightbox();
    }
  });

  // --------------------------------------------------------------------------
  // 5. Toast & Clipboard Utility (with fallback when Clipboard API blocked)
  // --------------------------------------------------------------------------
  let toastTimer = null;

  window.showToast = (msg) => {
    const toast = document.getElementById('toast');
    const text = document.getElementById('toast-msg');
    if (!toast || !text) return;
    text.textContent = msg;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
    }, 2800);
  };

  function fallbackCopy(value) {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  window.copyText = async (value, btn) => {
    let copied = false;
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        copied = true;
      } catch {
        copied = fallbackCopy(value);
      }
    } else {
      copied = fallbackCopy(value);
    }

    if (copied) {
      window.showToast(`Copied: ${value}`);
      if (btn) {
        const prev = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-check"></i><span>Copied</span>';
        setTimeout(() => {
          btn.innerHTML = prev;
        }, 2000);
      }
    } else {
      window.showToast(`Copy manually: ${value}`);
    }
  };
})();
