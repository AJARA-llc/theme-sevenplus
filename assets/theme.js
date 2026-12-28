(() => {
  'use strict';

  /* Click tracking. Publishes to Shopify's analytics bus; a Custom Pixel
     (Settings > Customer events) subscribes to these names and forwards to GA4. */
  const track = (name, label) => {
    const payload = { label, path: window.location.pathname };
    window.Shopify?.analytics?.publish?.(name, payload);
  };
  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-track]');
    if (el) track(el.dataset.track, el.dataset.trackLabel || '');
  });

  /* Fires once per page view, when a section reaches the middle of the screen. */
  const observeSections = (scope) => {
    const observer = new IntersectionObserver(
      (entries) => entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        observer.unobserve(entry.target);
        track('section_view', entry.target.dataset.sectionName);
      }),
      { rootMargin: '-50% 0px -50% 0px' }
    );
    scope.querySelectorAll('[data-section-name]').forEach((section) => observer.observe(section));
  };
  /* "toggle" does not bubble, so listen in the capture phase. */
  document.addEventListener('toggle', (event) => {
    const el = event.target;
    if (el.open && el.dataset?.trackOpen) track(el.dataset.trackOpen, el.dataset.trackLabel || '');
  }, true);

  /* Selects that apply immediately: sort order, language, country. */
  document.addEventListener('change', (event) => {
    if (event.target.matches('[data-autosubmit]')) event.target.form?.requestSubmit();
  });

  /* "Most reviews" is not a Shopify sort order: read every page of the list, then order the cards by review count. */
  const initReviewSort = async () => {
    const select = document.querySelector('[data-review-sort]');
    const grid = document.querySelector('[data-product-grid]');
    if (!select?.form || !grid) return;
    select.add(new Option(select.dataset.reviewSort, 'reviews'));
    select.form.addEventListener('submit', () => { select.name = select.value === 'reviews' ? 'order' : 'sort_by'; });
    const url = new URL(window.location.href);
    if (url.searchParams.get('order') !== 'reviews') return;
    const previous = select.value;
    select.value = 'reviews';
    grid.setAttribute('aria-busy', 'true');
    try {
      const current = Number(url.searchParams.get('page')) || 1;
      const section = grid.closest('.shopify-section')?.id.replace('shopify-section-', '');
      if (section) url.searchParams.set('section_id', section);
      const pages = await Promise.all(Array.from({ length: Number(grid.dataset.pages) || 1 }, async (_, i) => {
        if (i + 1 === current) return [...grid.children];
        const pageUrl = new URL(url);
        pageUrl.searchParams.set('page', i + 1);
        const response = await fetch(pageUrl);
        if (!response.ok) throw new Error(response.status);
        const list = new DOMParser().parseFromString(await response.text(), 'text/html').querySelector('[data-product-grid]');
        if (!list) throw new Error('no list');
        return [...list.children].map((item) => document.importNode(item, true));
      }));
      const count = (item) => Number(item.querySelector('[data-review-count]')?.dataset.reviewCount) || 0;
      grid.replaceChildren(...pages.flat().sort((a, b) => count(b) - count(a)));
      document.querySelector('.pagination')?.remove();
    } catch {
      select.value = previous; /* the normal list stays as it was */
    }
    grid.removeAttribute('aria-busy');
  };
  initReviewSort();

  /* Favorites: product handles, newest first, kept on this device. Works in memory when storage is blocked. */
  const favorites = (() => {
    const key = 'sevenplus:favorites';
    const dialog = document.querySelector('[data-favorites]');
    let memory = [];
    const read = () => {
      try {
        const saved = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(saved) ? saved.filter((handle) => typeof handle === 'string') : [];
      } catch { return memory; }
    };
    const write = (handles) => {
      memory = handles.slice(0, 50);
      try { localStorage.setItem(key, JSON.stringify(memory)); } catch { /* private mode: lasts until the page closes */ }
    };
    const paint = (scope = document) => {
      const saved = read();
      scope.querySelectorAll('[data-favorite]').forEach((button) => button.setAttribute('aria-pressed', String(saved.includes(button.dataset.favorite))));
      document.querySelectorAll('[data-favorites-count]').forEach((count) => { count.textContent = saved.length; count.hidden = !saved.length; });
    };
    if (!dialog) return { paint };
    const list = dialog.querySelector('[data-favorites-list]');
    const status = dialog.querySelector('[data-favorites-status]');
    const load = async (handle) => {
      const response = await fetch(dialog.dataset.url.replace('[handle]', encodeURIComponent(handle)));
      if (response.status === 404) return null; /* no longer sold */
      if (!response.ok) throw new Error(String(response.status));
      return new DOMParser().parseFromString(await response.text(), 'text/html').querySelector('[data-favorite-item]');
    };
    const open = async () => {
      const handles = read();
      list.replaceChildren();
      status.textContent = handles.length ? status.dataset.loading : status.dataset.empty;
      dialog.showModal();
      track('favorites_open', String(handles.length));
      if (!handles.length) return;
      const found = await Promise.allSettled(handles.map(load));
      const gone = handles.filter((_, i) => found[i].status === 'fulfilled' && !found[i].value);
      if (gone.length) write(read().filter((handle) => !gone.includes(handle)));
      const saved = read();
      list.replaceChildren(...found.flatMap(({ value }, i) => {
        if (!value || !saved.includes(handles[i])) return [];
        const row = document.createElement('li');
        row.append(document.importNode(value, true));
        return [row];
      }));
      status.textContent = found.some(({ status: state }) => state === 'rejected') ? status.dataset.error : list.children.length ? '' : status.dataset.empty;
      paint();
    };
    document.addEventListener('click', (event) => {
      if (event.target.closest('[data-favorites-open]')) { open(); return; }
      if (event.target.closest('[data-favorites-close]') || event.target === dialog) { dialog.close(); return; }
      const button = event.target.closest('[data-favorite]');
      if (!button) return;
      const { favorite: handle } = button.dataset;
      const saved = read();
      const adding = !saved.includes(handle);
      write(adding ? [handle, ...saved] : saved.filter((item) => item !== handle));
      track(adding ? 'favorite_add' : 'favorite_remove', handle);
      if (!adding && list.contains(button)) {
        button.closest('li').remove();
        if (!list.children.length) status.textContent = status.dataset.empty;
        dialog.querySelector('[data-favorites-close]').focus();
      }
      paint();
    });
    window.addEventListener('storage', (event) => { if (event.key === key) paint(); });
    /* Cards also arrive later (diagnosis, recommendations, sorting). */
    new MutationObserver((changes) => {
      if (changes.some(({ addedNodes }) => [...addedNodes].some((node) => node.nodeType === 1 && (node.matches('[data-favorite]') || node.querySelector('[data-favorite]'))))) paint();
    }).observe(document.body, { childList: true, subtree: true });
    return { paint };
  })();
  favorites.paint();

  /* Menus close on Escape or on a click outside. */
  const menus = '[data-drawer][open], [data-dropdown][open]';
  document.querySelectorAll('[data-drawer]').forEach((drawer) => {
    drawer.addEventListener('toggle', () => document.body.classList.toggle('has-open-menu', drawer.open));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    document.querySelectorAll(menus).forEach((menu) => {
      menu.open = false;
      menu.querySelector('summary')?.focus();
    });
  });
  document.addEventListener('click', (event) => {
    document.querySelectorAll(menus).forEach((menu) => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });

  /* A cached or long-open page can outlive an offer, so check the end again (Japan time). */
  const checkCampaigns = () => {
    const now = Number(
      new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' })
        .format(new Date())
        .replace(/\D/g, '')
    );
    document.querySelectorAll('[data-ends-at]').forEach((banner) => {
      const end = Number(banner.dataset.endsAt);
      if (end > 0 && now > end && !window.Shopify?.designMode) {
        banner.remove();
        return;
      }
      const lastDay = end > 0 && Math.floor(now / 10000) === Math.floor(end / 10000);
      const { sticky } = banner.dataset;
      banner.classList.toggle('is-sticky', sticky === 'always' || (sticky === 'last_day' && lastDay));
    });
  };
  checkCampaigns();
  document.addEventListener('shopify:section:load', checkCampaigns);
  setInterval(checkCampaigns, 30000);

  const initProduct = (root) => {
    const picker = root.querySelector('[data-variant-picker]');
    const form = root.querySelector('[data-product-form]');
    if (!picker || !form) return;

    const variants = JSON.parse(root.querySelector('[data-variants]').textContent);
    const strings = JSON.parse(root.querySelector('[data-product-strings]').textContent);
    const select = form.querySelector('[data-variant-select]');
    const button = form.querySelector('[data-add-button]');
    const dynamicCheckout = form.querySelector('[data-dynamic-checkout]');
    const price = root.querySelector('[data-price]');
    const gallery = root.querySelector('[data-gallery]');
    const sticky = root.querySelector('[data-sticky-buy]');
    const groups = [...picker.querySelectorAll('fieldset')];

    const selection = () => groups.map((group) => group.querySelector('input:checked')?.value);

    /* Mark values that lead to no purchasable variant given the other choices. */
    const markAvailability = () => {
      const chosen = selection();
      groups.forEach((group, index) => {
        group.querySelectorAll('input').forEach((input) => {
          const possible = variants.some(
            (variant) =>
              variant.available &&
              variant.options.every((value, i) => (i === index ? value === input.value : value === chosen[i]))
          );
          input.classList.toggle('is-unavailable', !possible);
        });
      });
    };

    const showMedia = (variant, behavior) => {
      const media = variant?.mediaId && gallery?.querySelector(`[data-media-id="${variant.mediaId}"]`);
      if (!media) return;
      gallery.querySelectorAll('.is-active').forEach((item) => item.classList.remove('is-active'));
      media.classList.add('is-active');
      const left = media.getBoundingClientRect().left - gallery.getBoundingClientRect().left + gallery.scrollLeft;
      gallery.scrollTo({ left, behavior });
    };

    const update = () => {
      const chosen = selection();
      const variant = variants.find((item) => item.options.every((value, i) => value === chosen[i]));
      markAvailability();

      button.disabled = !variant?.available;
      button.textContent = !variant ? strings.unavailable : variant.available ? strings.add : strings.soldOut;
      if (dynamicCheckout) dynamicCheckout.hidden = !variant?.available;
      if (sticky) {
        const stickyButton = sticky.querySelector('[data-sticky-button]');
        stickyButton.disabled = button.disabled;
        stickyButton.textContent = variant?.available ? sticky.dataset.label || strings.add : button.textContent;
        sticky.querySelector('[data-sticky-variant]').textContent = variant ? variant.title : chosen.join(' / ');
        if (variant) sticky.querySelector('[data-sticky-price]').innerHTML = variant.priceHtml;
      }
      if (!variant) return;

      if (price) price.innerHTML = variant.priceHtml;
      select.value = String(variant.id);
      select.dispatchEvent(new Event('change', { bubbles: true }));

      const url = new URL(window.location.href);
      url.searchParams.set('variant', variant.id);
      window.history.replaceState({}, '', url);

      showMedia(variant, 'smooth');
    };

    picker.addEventListener('change', update);
    /* Arriving with a chosen variant (hero coins, ads, shared links): open on its photo. */
    const linked = new URLSearchParams(window.location.search).get('variant');
    if (linked) showMedia(variants.find((variant) => String(variant.id) === linked), 'instant');
    markAvailability();
  };

  /* Long descriptions: every h2 becomes a section that opens on tap; the first one starts open. Nothing is removed. */
  const initDescription = (root) => {
    [...root.querySelectorAll('h2')].forEach((title, index) => {
      const body = [];
      for (let node = title.nextSibling; node && node.nodeName !== 'H2'; node = node.nextSibling) body.push(node);
      if (!body.some((node) => node.nodeType === 1)) return;
      const section = document.createElement('details');
      const summary = document.createElement('summary');
      const content = document.createElement('div');
      section.className = 'faq';
      section.open = index === 0;
      title.before(section);
      summary.append(title);
      content.append(...body);
      section.append(summary, content);
    });
  };

  /* Appears once the real buy button has scrolled off the top (small screens only, see CSS). */
  const initSticky = (root) => {
    const sticky = root.querySelector('[data-sticky-buy]');
    const button = root.querySelector('[data-add-button]');
    if (!sticky || !button) return;
    /* The root reaches far below the viewport, so "not intersecting" only ever means
       "above the header". Jumps past the button are caught as well as slow scrolling. */
    new IntersectionObserver(
      ([entry]) => {
        sticky.hidden = entry.isIntersecting;
        document.body.classList.toggle('has-sticky-buy', !sticky.hidden);
      },
      { rootMargin: '-60px 0px 100000px 0px' }
    ).observe(button);
  };

  /* First view films. Only the ones on screen load; none when the visitor asked for less motion or less data. */
  const initShopHero = (root) => {
    const pause = root.querySelector('[data-hero-pause]');
    const films = [...root.querySelectorAll('video')];
    if (!films.length || matchMedia('(prefers-reduced-motion: reduce)').matches || navigator.connection?.saveData) return;
    let stopped = false;
    let inView = true;
    const update = () => films.forEach((film) => {
      film.muted = true;
      if (stopped || !inView || !film.checkVisibility()) { film.pause(); return; }
      film.play().then(() => {
        film.classList.add('is-playing');
        root.classList.remove('is-still');
        pause.hidden = false;
      }).catch((error) => {
        if (error.name !== 'NotAllowedError') return; /* interrupted by a pause, for example */
        /* Low power mode refuses autoplay: the still picture drifts slowly and the button starts the film. */
        stopped = true;
        root.classList.add('is-still');
        pause.hidden = false;
        pause.setAttribute('aria-pressed', 'true');
      });
    });
    pause.addEventListener('click', () => {
      stopped = !stopped;
      pause.setAttribute('aria-pressed', String(stopped));
      update();
    });
    new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; update(); }).observe(root);
    matchMedia('(min-width: 750px)').addEventListener('change', update);
  };

  /* One choice of metal changes every pendant, and each link opens on that colour. */
  const initMetals = (root) => {
    const show = (metal) => root.querySelectorAll('li').forEach((item) => {
      const photos = [...item.querySelectorAll('[data-metal]')];
      const next = photos.find((photo) => photo.dataset.metal === metal);
      if (!next) return;
      photos.forEach((photo) => { photo.hidden = photo !== next; });
      item.querySelector('a').href = next.dataset.url;
    });
    const load = () => root.querySelectorAll('img').forEach((img) => { img.loading = 'eager'; });
    root.addEventListener('pointerover', load, { once: true });
    root.addEventListener('focusin', load, { once: true });
    root.addEventListener('change', (event) => show(event.target.value));
    const chosen = root.querySelector('input:checked');
    if (chosen) show(chosen.value);
  };

  /* Choosing a coin shows that finish and carries it through to the product page. */
  const initHero = (root) => {
    const link = root.querySelector('[data-hero-link]');
    const photos = [...root.querySelectorAll('[data-hero-photo]')];
    const show = (photo) => photos.forEach((item) => { item.hidden = item !== photo; });

    /* Fetch the other finishes once the page itself has finished loading. */
    const preload = () => photos.forEach((photo) => {
      const image = photo.querySelector('img');
      if (image) image.loading = 'eager';
    });
    if (document.readyState === 'complete') preload();
    else window.addEventListener('load', preload, { once: true });

    const productLink = link && /\/products\//.test(link.getAttribute('href'));
    root.addEventListener('change', async (event) => {
      const input = event.target.closest('input[data-variant]');
      if (!input) return;
      root.dataset.finish = input.value;
      if (productLink) {
        const url = new URL(link.href);
        url.searchParams.set('variant', input.dataset.variant);
        link.href = url.pathname + url.search;
      }

      /* Keep the current photo until the next one can be painted. */
      const next = photos.find((photo) => photo.dataset.heroPhoto === input.value);
      const image = next?.querySelector('img');
      if (image) {
        image.loading = 'eager';
        await image.decode().catch(() => {});
      }
      if (next && input.checked) show(next);
    });
  };

  const initCoupon = (root) => {
    const button = root.querySelector('[data-coupon-copy]');
    const code = root.querySelector('[data-coupon-code]');
    const status = root.querySelector('[data-coupon-status]');
    button?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code.textContent.trim());
        const label = button.textContent;
        button.textContent = button.dataset.copied;
        status.textContent = button.dataset.copied;
        button.disabled = true;
        setTimeout(() => {
          button.textContent = label;
          status.textContent = '';
          button.disabled = false;
        }, 2000);
      } catch {
        /* Clipboard blocked: select the code so it can be copied by hand. */
        window.getSelection().selectAllChildren(code);
      }
    });
  };

  /* Native horizontal scrolling; the buttons are a mouse and keyboard convenience. */
  /* First finder question in the hero: pass the answer on and continue with question two. */
  const initHeroQuiz = (root) => {
    root.addEventListener('click', (event) => {
      const choice = event.target.closest('[data-budget]');
      const finder = document.querySelector('[data-finder]');
      const answer = choice && finder && [...finder.querySelectorAll('[data-finder-step="budget"] button')].find((button) => button.value === choice.dataset.budget);
      if (!answer) return;
      event.preventDefault();
      if (answer.closest('[data-finder-step]').hidden) finder.querySelector('[data-finder-reset]').click();
      answer.click();
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      finder.closest('section').scrollIntoView({ behavior: smooth ? 'smooth' : 'auto' });
    });
  };

  /* Hero scenes: the buttons follow the photo on screen and open the one that is tapped. */
  const initScenes = (root) => {
    const track = root.querySelector('[data-scenes-track]');
    const buttons = [...root.querySelectorAll('[data-scenes-nav] button')];
    if (!track || !buttons.length) return;
    const slides = [...track.children];
    const steps = [...root.querySelectorAll('[data-scenes-step]')];
    let current = 0;
    const update = () => {
      const active = Math.min(slides.length - 1, Math.round(track.scrollLeft / slides[0].offsetWidth));
      current = active;
      steps.forEach((step) => { step.disabled = step.dataset.scenesStep === '1' ? active === slides.length - 1 : active === 0; });
      buttons.forEach((button, index) => (index === active ? button.setAttribute('aria-current', 'true') : button.removeAttribute('aria-current')));
    };
    const open = (index) => {
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      track.scrollTo({ left: slides[index].offsetLeft - slides[0].offsetLeft, behavior: smooth ? 'smooth' : 'auto' });
    };
    buttons.forEach((button, index) => button.addEventListener('click', () => open(index)));
    steps.forEach((step) => step.addEventListener('click', () => open(Math.min(slides.length - 1, Math.max(0, current + Number(step.dataset.scenesStep))))));
    track.addEventListener('scroll', update, { passive: true });
    addEventListener('resize', update);
    update();
  };

  const initSlider = (root) => {
    const track = root.querySelector('[data-slider-track]');
    const controls = root.querySelector('[data-slider-controls]');
    if (!track || !controls) return;
    const previous = controls.querySelector('[data-slider-prev]');
    const next = controls.querySelector('[data-slider-next]');
    const dots = controls.querySelector('[data-slider-dots]');

    const refresh = () => {
      const end = track.scrollWidth - track.clientWidth;
      controls.hidden = end <= 1;
      previous.disabled = track.scrollLeft <= 1;
      next.disabled = track.scrollLeft >= end - 1;
      const slide = track.firstElementChild;
      if (!slide) return;
      const step = slide.offsetWidth + (parseFloat(getComputedStyle(track).columnGap) || 0);
      const count = Math.max(1, Math.round(end / step) + 1);
      if (dots.childElementCount !== count) dots.replaceChildren(...Array.from({ length: count }, () => document.createElement('i')));
      const active = end > 1 ? Math.round((track.scrollLeft / end) * (count - 1)) : 0;
      [...dots.children].forEach((dot, index) => dot.classList.toggle('is-active', index === active));
    };
    const move = (direction) => {
      const slide = track.firstElementChild;
      if (!slide) return;
      const gap = parseFloat(getComputedStyle(track).columnGap) || 0;
      track.scrollBy({ left: direction * (slide.offsetWidth + gap) });
    };
    previous.addEventListener('click', () => move(-1));
    next.addEventListener('click', () => move(1));
    track.addEventListener('scroll', refresh, { passive: true });
    new ResizeObserver(refresh).observe(track);
    refresh();
  };

  /* Product finder. Events carry the chosen options only, never anything about the person. */
  const initFinder = (root) => {
    const steps = [...root.querySelectorAll('[data-finder-step]')];
    const strings = JSON.parse(root.querySelector('[data-finder-strings]').textContent);
    const progress = root.querySelector('[data-finder-progress]');
    const bar = root.querySelector('[data-finder-bar]');
    const back = root.querySelector('[data-finder-back]');
    const results = root.querySelector('[data-finder-results]');
    const heading = root.querySelector('[data-finder-heading]');
    const list = root.querySelector('[data-finder-list]');
    const answers = {};
    let current = 0;
    let started = false;
    let pool;

    const loadPool = async () => {
      const response = await fetch(root.dataset.url);
      if (!response.ok) throw new Error(String(response.status));
      const html = new DOMParser().parseFromString(await response.text(), 'text/html');
      return [...html.querySelectorAll('[data-finder-pool] > li')];
    };
    const show = (index, focus) => {
      current = index;
      steps.forEach((step, i) => { step.hidden = i !== index; });
      results.hidden = true;
      back.hidden = index === 0;
      progress.textContent = strings.progress.replace('[current]', index + 1).replace('[total]', steps.length);
      bar.hidden = false;
      bar.firstElementChild.style.width = `${((index + 1) / steps.length) * 100}%`;
      if (focus) steps[index].querySelector('button').focus({ preventScroll: true });
    };

    const pick = (items) => {
      const [low, high] = (answers.budget?.value || '').split('-').map(Number);
      const inBudget = (item) => {
        const price = Number(item.dataset.price);
        return !answers.budget?.value || (price >= low && (!high || price <= high));
      };
      /* Item first: someone looking for a bracelet should not be shown necklaces above it. */
      const wanted = ['item', 'shape'].filter((key) => answers[key].value);
      const matches = (item) => wanted.filter((key) => item.dataset[key].split('|').includes(answers[key].value));
      /* Sports bands never mix into other choices. */
      const suits = (item) => answers.item.value === 'スポーツバンド' || !item.dataset.item.split('|').includes('スポーツバンド');
      const candidates = items.filter(inBudget).filter(suits).map((item, order) => ({ item, order, keys: matches(item) }));
      const matching = candidates.filter(({ keys }) => keys.length > 0);
      return (matching.length ? matching : candidates)
        .map((entry) => ({ ...entry, exact: entry.keys.length === wanted.length }))
        .sort((a, b) => b.keys.length - a.keys.length || b.keys.includes('item') - a.keys.includes('item') || a.order - b.order)
        .slice(0, 3);
    };

    const finish = async () => {
      steps.forEach((step) => { step.hidden = true; });
      progress.textContent = strings.loading;
      let found = [];
      try {
        pool ??= loadPool();
        found = pick(await pool);
      } catch {
        pool = undefined;
      }
      list.replaceChildren(...found.map(({ item, keys }) => {
        const card = document.importNode(item, true);
        const reason = card.querySelector('[data-reason]');
        const labels = keys.map((key) => answers[key].label);
        if (answers.budget?.label) labels.push(answers.budget.label);
        if (!reason.textContent.trim() && labels.length) reason.textContent = strings.reason.replace('[matches]', labels.join('・'));
        return card;
      }));
      progress.textContent = '';
      heading.textContent = !found.length ? strings.none : found.some(({ exact }) => exact) ? strings.exact : strings.near;
      bar.hidden = true;
      results.hidden = false;
      back.hidden = false;
      heading.focus({ preventScroll: true });
      track('recommendation_complete', [answers.budget, answers.item, answers.shape].map((answer) => answer?.value || 'any').join('/'));
    };

    root.addEventListener('submit', (event) => event.preventDefault());
    root.addEventListener('click', (event) => {
      const option = event.target.closest('[data-finder-step] button');
      if (option) {
        if (!started) {
          started = true;
          track('recommendation_start', option.value);
          pool = loadPool();
          pool.catch(() => { pool = undefined; });
        }
        const step = option.closest('[data-finder-step]');
        step.querySelectorAll('button').forEach((button) => button.setAttribute('aria-pressed', button === option));
        answers[step.dataset.finderStep] = { value: option.value, label: option.dataset.label };
        if (current + 1 < steps.length) show(current + 1, true);
        else finish();
      } else if (event.target.closest('[data-finder-back]')) {
        show(results.hidden ? current - 1 : steps.length - 1, true);
      } else if (event.target.closest('[data-finder-reset]')) {
        started = false;
        root.querySelectorAll('[aria-pressed]').forEach((button) => button.removeAttribute('aria-pressed'));
        show(0, true);
        root.closest('section').scrollIntoView();
      }
    });
    show(0, false);
  };

  /* YouTube loads only after the shopper presses play. */
  const initVideo = (root) => {
    const poster = root.querySelector('[data-video-play]');
    const label = root.dataset.video;
    poster?.addEventListener('click', (event) => {
      event.preventDefault();
      const frame = document.createElement('iframe');
      const origin = 'https://www.youtube-nocookie.com';
      frame.src = `${origin}/embed/${encodeURIComponent(label)}?autoplay=1&playsinline=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`;
      frame.title = root.dataset.title || 'YouTube';
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.addEventListener('load', () => frame.contentWindow.postMessage('{"event":"listening"}', origin));
      let completed = false;
      window.addEventListener('message', (message) => {
        if (completed || message.source !== frame.contentWindow || message.origin !== origin) return;
        try {
          const data = JSON.parse(message.data);
          if (data.info === 0 || data.info?.playerState === 0) {
            completed = true;
            track('video_complete', label);
          }
        } catch { /* Not a player message. */ }
      });
      poster.replaceWith(frame);
      frame.focus();
      track('video_play', label);
    });
  };

  const init = (scope) => {
    observeSections(scope);
    scope.querySelectorAll('[data-finder]').forEach(initFinder);
    scope.querySelectorAll('[data-video]').forEach(initVideo);
    scope.querySelectorAll('[data-product]').forEach(initProduct);
    scope.querySelectorAll('[data-product]').forEach(initSticky);
    scope.querySelectorAll('[data-description]').forEach(initDescription);
    scope.querySelectorAll('[data-hero]').forEach(initHero);
    scope.querySelectorAll('[data-metals]').forEach(initMetals);
    scope.querySelectorAll('[data-coupon]').forEach(initCoupon);
    scope.querySelectorAll('[data-slider]').forEach(initSlider);
    scope.querySelectorAll('[data-scenes]').forEach(initScenes);
    scope.querySelectorAll('[data-hero-quiz]').forEach(initHeroQuiz);
    scope.querySelectorAll('[data-shop-hero]').forEach(initShopHero);
  };
  init(document);
  document.addEventListener('shopify:section:load', (event) => init(event.target));
  /* Bring the slide being edited into view in the theme editor. */
  document.addEventListener('shopify:block:select', (event) => {
    event.target.closest('[data-slider-track], [data-scenes-track]')?.scrollTo({ left: event.target.offsetLeft - event.target.parentElement.offsetLeft });
  });

  /* Recommendations are only available through the section rendering endpoint. */
  class RelatedProducts extends HTMLElement {
    connectedCallback() {
      if (this.childElementCount > 0) return;
      const observer = new IntersectionObserver(
        async ([entry]) => {
          if (!entry.isIntersecting) return;
          observer.disconnect();
          try {
            const response = await fetch(this.dataset.url);
            if (!response.ok) return;
            const html = new DOMParser().parseFromString(await response.text(), 'text/html');
            const content = html.querySelector('related-products');
            if (content?.childElementCount) this.replaceChildren(...content.children);
          } catch {
            /* Optional content: leave the slot empty when the request fails. */
          }
        },
        { rootMargin: '400px' }
      );
      observer.observe(this);
    }
  }
  customElements.define('related-products', RelatedProducts);
})();
