'use strict';

(() => {
  /**
   * Supported game states for G1553: Isotope Potentiometer.
   */
  const GameState = Object.freeze({
    MENU: 'MENU',
    PLAYING: 'PLAYING',
    PAUSED: 'PAUSED',
    GAME_OVER: 'GAME_OVER',
  });

  const PREVENT_DEFAULT_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Space',
  ]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  class IsotopePotentiometerApp {
    constructor() {
      this.canvas = document.getElementById('gameCanvas');
      this.container = document.getElementById('canvasContainer');
      this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

      if (!this.canvas || !this.container || !this.ctx) {
        throw new Error('Required canvas or container elements were not found in DOM.');
      }

      // HUD & overlay references
      this.elements = {
        stateBadge: document.getElementById('stateBadge'),
        stateDot: document.getElementById('stateDot'),
        telemetryValue: document.getElementById('telemetryValue'),
        activeInputReadout: document.getElementById('activeInputReadout'),
        canvasSizeReadout: document.getElementById('canvasSizeReadout'),
        menuScreen: document.getElementById('menuScreen'),
        pauseScreen: document.getElementById('pauseScreen'),
        gameOverScreen: document.getElementById('gameOverScreen'),
        startButton: document.getElementById('startButton'),
        resumeButton: document.getElementById('resumeButton'),
        endSessionButton: document.getElementById('endSessionButton'),
        pauseMenuButton: document.getElementById('pauseMenuButton'),
        restartButton: document.getElementById('restartButton'),
        gameOverMenuButton: document.getElementById('gameOverMenuButton'),
      };

      // Viewport metrics (CSS pixels)
      this.width = 800;
      this.height = 500;
      this.dpr = 1;

      // Core state & loop timing
      this.state = GameState.MENU;
      this.lastTimestamp = 0;
      this.rafId = null;
      this.elapsedTime = 0;
      this.sessionTime = 0;

      // Potentiometer interface state driven by keyboard controls
      this.potential = 50; // 0..100
      this.gain = 50; // 0..100
      this.sweepOffset = 0;

      // Keyboard state
      this.pressedKeys = new Set();

      // Bound handlers
      this.handleResize = this.resizeCanvas.bind(this);
      this.handleKeyDown = this.onKeyDown.bind(this);
      this.handleKeyUp = this.onKeyUp.bind(this);
      this.handleBlur = this.onWindowBlur.bind(this);
      this.loop = this.gameLoop.bind(this);
    }

    /**
     * Initialize canvas sizing, UI listeners, keyboard controls, and start the render loop.
     */
    init() {
      this.resizeCanvas();
      this.bindEvents();
      this.setState(GameState.MENU);
      this.rafId = window.requestAnimationFrame(this.loop);
    }

    bindEvents() {
      window.addEventListener('resize', this.handleResize);
      window.addEventListener('keydown', this.handleKeyDown);
      window.addEventListener('keyup', this.handleKeyUp);
      window.addEventListener('blur', this.handleBlur);

      if (typeof ResizeObserver === 'function') {
        this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
        this.resizeObserver.observe(this.container);
      }

      if (this.elements.startButton) {
        this.elements.startButton.addEventListener('click', () => this.startGame());
      }
      if (this.elements.resumeButton) {
        this.elements.resumeButton.addEventListener('click', () => {
          if (this.state === GameState.PAUSED) {
            this.setState(GameState.PLAYING);
          }
        });
      }
      if (this.elements.endSessionButton) {
        this.elements.endSessionButton.addEventListener('click', () => {
          if (this.state === GameState.PAUSED || this.state === GameState.PLAYING) {
            this.setState(GameState.GAME_OVER);
          }
        });
      }
      if (this.elements.pauseMenuButton) {
        this.elements.pauseMenuButton.addEventListener('click', () => {
          this.setState(GameState.MENU);
        });
      }
      if (this.elements.restartButton) {
        this.elements.restartButton.addEventListener('click', () => this.startGame());
      }
      if (this.elements.gameOverMenuButton) {
        this.elements.gameOverMenuButton.addEventListener('click', () => {
          this.setState(GameState.MENU);
        });
      }
    }

    /**
     * Resize the HTML5 canvas cleanly for any viewport and devicePixelRatio.
     */
    resizeCanvas() {
      const rect = this.container.getBoundingClientRect();
      const cssWidth = Math.max(240, Math.floor(rect.width));
      const cssHeight = Math.max(180, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      this.width = cssWidth;
      this.height = cssHeight;
      this.dpr = dpr;

      this.canvas.width = Math.floor(cssWidth * dpr);
      this.canvas.height = Math.floor(cssHeight * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (this.elements.canvasSizeReadout) {
        this.elements.canvasSizeReadout.textContent = `${cssWidth} × ${cssHeight}`;
      }
    }

    /**
     * Transition cleanly between MENU, PLAYING, PAUSED, and GAME_OVER states.
     */
    setState(nextState) {
      if (!Object.values(GameState).includes(nextState)) {
        throw new Error(`Invalid game state: ${nextState}`);
      }

      this.state = nextState;
      this.pressedKeys.clear();
      this.syncUI();
    }

    startGame() {
      this.potential = 50;
      this.gain = 50;
      this.sessionTime = 0;
      this.setState(GameState.PLAYING);
      this.canvas.focus?.();
    }

    syncUI() {
      const {
        stateBadge,
        stateDot,
        menuScreen,
        pauseScreen,
        gameOverScreen,
        activeInputReadout,
      } = this.elements;

      if (stateBadge) {
        stateBadge.textContent = this.state;
      }
      if (stateDot) {
        stateDot.dataset.state = this.state;
      }

      if (menuScreen) {
        menuScreen.hidden = this.state !== GameState.MENU;
      }
      if (pauseScreen) {
        pauseScreen.hidden = this.state !== GameState.PAUSED;
      }
      if (gameOverScreen) {
        gameOverScreen.hidden = this.state !== GameState.GAME_OVER;
      }

      if (activeInputReadout && this.state !== GameState.PLAYING) {
        activeInputReadout.textContent = this.state;
      }

      this.updateTelemetryReadout();
    }

    updateTelemetryReadout() {
      if (this.elements.telemetryValue) {
        this.elements.telemetryValue.textContent = `${this.potential.toFixed(1)}%`;
      }
    }

    onKeyDown(event) {
      const code = event.code;

      if (PREVENT_DEFAULT_KEYS.has(code)) {
        event.preventDefault();
      }

      if (event.repeat && (code === 'KeyP' || code === 'Escape' || code === 'Enter')) {
        return;
      }

      // Global state transitions via keyboard
      if (code === 'KeyP' || code === 'Escape') {
        if (this.state === GameState.PLAYING) {
          this.setState(GameState.PAUSED);
          return;
        }
        if (this.state === GameState.PAUSED) {
          this.setState(GameState.PLAYING);
          return;
        }
      }

      if (code === 'Enter' || code === 'Space') {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== 'BUTTON') {
          if (this.state === GameState.MENU || this.state === GameState.GAME_OVER) {
            this.startGame();
            return;
          }
        }
      }

      this.pressedKeys.add(code);
    }

    onKeyUp(event) {
      this.pressedKeys.delete(event.code);
    }

    onWindowBlur() {
      this.pressedKeys.clear();
    }

    isAnyKeyPressed(codes) {
      for (let i = 0; i < codes.length; i += 1) {
        if (this.pressedKeys.has(codes[i])) {
          return true;
        }
      }
      return false;
    }

    /**
     * Main requestAnimationFrame loop.
     */
    gameLoop(timestamp) {
      if (this.lastTimestamp === 0) {
        this.lastTimestamp = timestamp;
      }

      const rawDt = (timestamp - this.lastTimestamp) / 1000;
      const dt = Math.min(Math.max(rawDt, 0), 0.1);
      this.lastTimestamp = timestamp;

      this.update(dt);
      this.render();

      this.rafId = window.requestAnimationFrame(this.loop);
    }

    /**
     * Update active game simulation and keyboard control inputs.
     */
    update(dt) {
      this.elapsedTime += dt;

      if (this.state !== GameState.PLAYING) {
        return;
      }

      this.sessionTime += dt;
      this.sweepOffset = (this.sweepOffset + dt * 55) % this.height;

      const adjustRate = 48; // units per second
      const left = this.isAnyKeyPressed(['ArrowLeft', 'KeyA']);
      const right = this.isAnyKeyPressed(['ArrowRight', 'KeyD']);
      const up = this.isAnyKeyPressed(['ArrowUp', 'KeyW']);
      const down = this.isAnyKeyPressed(['ArrowDown', 'KeyS']);

      let horizontalDelta = 0;
      if (left) horizontalDelta -= 1;
      if (right) horizontalDelta += 1;

      let verticalDelta = 0;
      if (up) verticalDelta += 1;
      if (down) verticalDelta -= 1;

      if (horizontalDelta !== 0) {
        this.potential = clamp(this.potential + horizontalDelta * adjustRate * dt, 0, 100);
      }

      if (verticalDelta !== 0) {
        this.gain = clamp(this.gain + verticalDelta * adjustRate * dt, 0, 100);
      }

      this.updateTelemetryReadout();

      if (this.elements.activeInputReadout) {
        const activeLabels = [];
        if (left) activeLabels.push('LEFT');
        if (right) activeLabels.push('RIGHT');
        if (up) activeLabels.push('UP');
        if (down) activeLabels.push('DOWN');
        this.elements.activeInputReadout.textContent =
          activeLabels.length > 0 ? activeLabels.join(' + ') : 'READY';
      }
    }

    /**
     * Render futuristic sci-fi HUD backdrop and Isotope Potentiometer gauge on canvas.
     */
    render() {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;

      ctx.clearRect(0, 0, w, h);

      this.drawBackgroundGrid(ctx, w, h);
      this.drawScanLine(ctx, w, h);
      this.drawPotentiometerCore(ctx, w, h);
      this.drawCanvasTelemetry(ctx, w, h);
    }

    drawBackgroundGrid(ctx, w, h) {
      const spacing = Math.max(28, Math.min(48, Math.round(Math.min(w, h) * 0.08)));

      ctx.save();
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.065)';
      ctx.lineWidth = 1;

      ctx.beginPath();
      for (let x = spacing; x < w; x += spacing) {
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, h);
      }
      for (let y = spacing; y < h; y += spacing) {
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(w, y + 0.5);
      }
      ctx.stroke();

      // Subtle center crosshairs
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.12)';
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.moveTo(w / 2, 16);
      ctx.lineTo(w / 2, h - 16);
      ctx.moveTo(16, h / 2);
      ctx.lineTo(w - 16, h / 2);
      ctx.stroke();
      ctx.restore();
    }

    drawScanLine(ctx, w, h) {
      if (this.state !== GameState.PLAYING) {
        return;
      }

      ctx.save();
      const gradient = ctx.createLinearGradient(0, this.sweepOffset - 24, 0, this.sweepOffset + 24);
      gradient.addColorStop(0, 'rgba(0, 240, 255, 0)');
      gradient.addColorStop(0.5, 'rgba(0, 240, 255, 0.08)');
      gradient.addColorStop(1, 'rgba(0, 240, 255, 0)');

      ctx.fillStyle = gradient;
      ctx.fillRect(0, Math.max(0, this.sweepOffset - 24), w, 48);
      ctx.restore();
    }

    drawPotentiometerCore(ctx, w, h) {
      const cx = w / 2;
      const cy = h / 2;
      const minDim = Math.min(w, h);
      const radius = Math.max(64, Math.min(185, minDim * 0.34));

      const accentColor =
        this.state === GameState.GAME_OVER
          ? '#ff3b5c'
          : this.state === GameState.PAUSED
          ? '#ffb020'
          : '#00f0ff';

      const secondaryColor =
        this.state === GameState.GAME_OVER
          ? 'rgba(255, 59, 92, 0.35)'
          : '#39ff88';

      ctx.save();
      ctx.translate(cx, cy);

      // Outer segmented containment ring
      const rotationAngle =
        this.state === GameState.PLAYING
          ? this.sessionTime * 0.4
          : this.state === GameState.MENU
          ? this.elapsedTime * 0.15
          : 0;

      ctx.save();
      ctx.rotate(rotationAngle);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
      ctx.lineWidth = 2;
      ctx.setLineDash([14, 10]);
      ctx.beginPath();
      ctx.arc(0, 0, radius + 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Potentiometer dial arc (-225 deg to +45 deg, i.e. 0.75*PI to 2.25*PI)
      const startAngle = Math.PI * 0.75;
      const endAngle = Math.PI * 2.25;
      const totalSpan = endAngle - startAngle;

      // Track background arc
      ctx.strokeStyle = 'rgba(125, 166, 190, 0.2)';
      ctx.lineWidth = Math.max(8, radius * 0.1);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, radius, startAngle, endAngle);
      ctx.stroke();

      // Active Potential Arc
      const valueRatio = this.potential / 100;
      const activeAngle = startAngle + totalSpan * valueRatio;

      ctx.strokeStyle = accentColor;
      ctx.shadowColor = accentColor;
      ctx.shadowBlur = this.state === GameState.PLAYING ? 14 : 6;
      ctx.beginPath();
      ctx.arc(0, 0, radius, startAngle, activeAngle);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Tick marks around potentiometer dial
      const tickCount = 20;
      for (let i = 0; i <= tickCount; i += 1) {
        const tickRatio = i / tickCount;
        const angle = startAngle + totalSpan * tickRatio;
        const isMajor = i % 5 === 0;
        const innerR = radius - (isMajor ? 22 : 15);
        const outerR = radius - 8;

        ctx.strokeStyle =
          tickRatio <= valueRatio ? secondaryColor : 'rgba(125, 166, 190, 0.35)';
        ctx.lineWidth = isMajor ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * innerR, Math.sin(angle) * innerR);
        ctx.lineTo(Math.cos(angle) * outerR, Math.sin(angle) * outerR);
        ctx.stroke();
      }

      // Inner Isotope Core Ring responding to Gain (W/S or Up/Down)
      const gainRadius = radius * (0.28 + (this.gain / 100) * 0.28);
      const pulse =
        this.state === GameState.PLAYING ? Math.sin(this.elapsedTime * 4) * 2.5 : 0;

      ctx.fillStyle =
        this.state === GameState.GAME_OVER
          ? 'rgba(255, 59, 92, 0.16)'
          : 'rgba(57, 255, 136, 0.12)';
      ctx.strokeStyle = secondaryColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(16, gainRadius + pulse), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Potentiometer Needle
      ctx.strokeStyle = '#e4f6ff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(
        Math.cos(activeAngle) * (radius - 6),
        Math.sin(activeAngle) * (radius - 6)
      );
      ctx.stroke();

      // Center Hub
      ctx.fillStyle = '#071320';
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(10, radius * 0.11), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Dial Value Readout at bottom of gauge
      ctx.fillStyle = '#e4f6ff';
      ctx.font = `700 ${Math.max(14, Math.round(radius * 0.16))}px "Cascadia Code", Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${this.potential.toFixed(1)}%`, 0, radius * 0.72);

      ctx.fillStyle = '#7da6be';
      ctx.font = `600 ${Math.max(10, Math.round(radius * 0.085))}px "Cascadia Code", Consolas, monospace`;
      ctx.fillText(`GAIN ${this.gain.toFixed(0)}%`, 0, radius * 0.92);

      ctx.restore();
    }

    drawCanvasTelemetry(ctx, w, h) {
      ctx.save();
      ctx.fillStyle = 'rgba(125, 166, 190, 0.85)';
      ctx.font = '12px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`SYS // G1553`, 22, 20);
      ctx.fillText(`MODE // ${this.state}`, 22, 38);

      ctx.textAlign = 'right';
      ctx.fillText(`UPTIME // ${this.sessionTime.toFixed(1)}s`, w - 22, 20);

      if (this.state === GameState.PLAYING) {
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(0, 240, 255, 0.75)';
        ctx.fillText(
          'A/D or LEFT/RIGHT: POTENTIAL   |   W/S or UP/DOWN: GAIN   |   P/ESC: PAUSE',
          w / 2,
          h - 24
        );
      }

      ctx.restore();
    }
  }

  function bootstrap() {
    const game = new IsotopePotentiometerApp();
    game.init();
    window.G1553Game = game;
    window.GameState = GameState;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
