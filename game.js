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

  const MotorState = Object.freeze({
    STOPPED: 'STOPPED',
    RUNNING: 'RUNNING',
    OVERLOAD: 'OVERLOAD',
  });

  const PREVENT_DEFAULT_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Space',
  ]);

  const WORLD = Object.freeze({
    WIDTH: 2200,
    HEIGHT: 720,
    FLOOR_Y: 600,
    CEILING_Y: 62,
    CENTER_X: 1100,
    LEFT_WALL_X: 110,
    RIGHT_WALL_X: 2090,
  });

  const CHAMBER_PLATFORMS = Object.freeze([
    { x: 270, y: 455, w: 340, h: 18 },
    { x: 1590, y: 455, w: 340, h: 18 },
    { x: 890, y: 566, w: 420, h: 34 },
    { x: 940, y: 536, w: 320, h: 30 },
  ]);

  const STATION_PLATFORMS = Object.freeze([
    { x: 240, y: 410, w: 420, h: 20 },
    { x: 1540, y: 410, w: 420, h: 20 },
    { x: 880, y: 485, w: 440, h: 20 },
  ]);

  const LAB_PLATFORMS = Object.freeze([
    { x: 260, y: 440, w: 320, h: 18 },
    { x: 920, y: 400, w: 360, h: 18 },
    { x: 1600, y: 440, w: 320, h: 18 },
  ]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  /**
   * Web Audio API synthesizer for sci-fi sound effects, ambient background music,
   * volume control, and mute toggling.
   */
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.musicOsc = null;
      this.musicGain = null;
      this.volume = 0.5;
      this.muted = false;
      this.lastTickTime = 0;
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return false;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.volume;
        this.masterGain.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return true;
    }

    setVolume(val) {
      this.volume = clamp(val, 0, 1);
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(
          this.muted ? 0 : this.volume,
          this.ctx.currentTime,
          0.02
        );
      }
    }

    toggleMute() {
      this.muted = !this.muted;
      this.setVolume(this.volume);
      return this.muted;
    }

    playTone(freq, duration, type = 'sine', gainVal = 0.15) {
      if (this.muted || !this.ensureContext()) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + duration);
    }

    playPotentiometerTick() {
      if (this.muted || !this.ensureContext()) return;
      const now = this.ctx.currentTime;
      if (now - this.lastTickTime < 0.06) return;
      this.lastTickTime = now;
      this.playTone(680, 0.04, 'triangle', 0.06);
    }

    playMotorToggle(enabled) {
      this.playTone(enabled ? 320 : 180, 0.16, 'sawtooth', 0.1);
    }

    playVoltageAlert(isCorrect) {
      if (isCorrect) {
        this.playTone(587.33, 0.18, 'sine', 0.12);
      } else {
        this.playTone(150, 0.2, 'sawtooth', 0.1);
      }
    }

    playCompletionFanfare() {
      if (this.muted || !this.ensureContext()) return;
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
        setTimeout(() => this.playTone(freq, 0.25, 'sine', 0.14), idx * 90);
      });
    }

    startMusic() {
      if (!this.ensureContext() || this.musicOsc) return;
      const now = this.ctx.currentTime;
      this.musicOsc = this.ctx.createOscillator();
      this.musicGain = this.ctx.createGain();
      this.musicOsc.type = 'sine';
      this.musicOsc.frequency.setValueAtTime(65.41, now);
      this.musicGain.gain.setValueAtTime(0.045, now);
      this.musicOsc.connect(this.musicGain);
      this.musicGain.connect(this.masterGain);
      this.musicOsc.start(now);
    }

    stopMusic() {
      if (this.musicOsc) {
        try {
          this.musicOsc.stop();
          this.musicOsc.disconnect();
        } catch {
          // ignore already stopped
        }
        this.musicOsc = null;
        this.musicGain = null;
      }
    }
  }

  /**
   * Interactive Half-Life Potentiometer with resistor track, scale, draggable wiper,
   * and real-time voltage division: Vout = Vin * (R2 / (R1 + R2)).
   */
  class HalfLifePotentiometer {
    constructor(vin = 12.0, totalResistanceOhms = 10000) {
      this.vin = vin;
      this.totalResistance = totalResistanceOhms;
      this.cx = WORLD.CENTER_X;
      this.cy = 330;
      this.radius = 148;
      this.startAngle = Math.PI * 0.75;
      this.endAngle = Math.PI * 2.25;
      this.reset();
    }

    reset() {
      this.wiperPos = 0.5; // 0..1
      this.targetWiperPos = 0.5;
      this.isDragging = false;
    }

    getR1() {
      return this.totalResistance * (1 - this.wiperPos);
    }

    getR2() {
      return this.totalResistance * this.wiperPos;
    }

    getVout() {
      const r1 = this.getR1();
      const r2 = this.getR2();
      const denom = r1 + r2;
      if (denom <= 0) return 0;
      return this.vin * (r2 / denom);
    }

    setTargetPosition(pos) {
      this.targetWiperPos = clamp(pos, 0, 1);
    }

    nudge(delta) {
      this.setTargetPosition(this.targetWiperPos + delta);
    }

    update(dt) {
      if (this.isDragging) {
        this.wiperPos = this.targetWiperPos;
      } else {
        const smooth = 1 - Math.exp(-18 * dt);
        this.wiperPos = lerp(this.wiperPos, this.targetWiperPos, smooth);
      }
    }

    hitTest(wx, wy) {
      const dx = wx - this.cx;
      const dy = wy - this.cy;
      const dist = Math.hypot(dx, dy);
      return dist >= this.radius - 36 && dist <= this.radius + 36;
    }

    setFromWorldPoint(wx, wy) {
      const dx = wx - this.cx;
      const dy = wy - this.cy;
      let angle = Math.atan2(dy, dx);
      if (angle < this.startAngle) {
        angle += Math.PI * 2;
      }
      const totalSpan = this.endAngle - this.startAngle;
      let ratio = (angle - this.startAngle) / totalSpan;
      // Clamp dead-zone at bottom gap
      if (ratio > 1 && ratio < 1.35) ratio = 1;
      else if (ratio >= 1.35) ratio = 0;
      this.setTargetPosition(ratio);
    }
  }

  /**
   * Independent animated electric motor powered by the Half-Life Potentiometer.
   */
  class ElectricMotor {
    constructor({ id, label, x, y, targetV, minV, maxV }) {
      this.id = id;
      this.label = label;
      this.x = x;
      this.y = y;
      this.targetV = targetV;
      this.minV = minV;
      this.maxV = maxV;
      this.reset();
    }

    reset() {
      this.enabled = true;
      this.suppliedV = 0;
      this.state = MotorState.STOPPED;
      this.angle = 0;
      this.angularVelocity = 0;
    }

    toggle() {
      this.enabled = !this.enabled;
    }

    adjustTarget(delta) {
      this.targetV = clamp(Number((this.targetV + delta).toFixed(1)), 2.0, 10.5);
      this.minV = Math.max(1.0, Number((this.targetV - 1.0).toFixed(1)));
      this.maxV = Math.min(12.0, Number((this.targetV + 1.5).toFixed(1)));
    }

    getCalibrationStatus() {
      if (!this.enabled) return 'OFFLINE';
      if (this.state === MotorState.OVERLOAD) return 'OVERLOAD';
      if (this.state === MotorState.STOPPED) return 'LOW_VOLT';
      if (Math.abs(this.suppliedV - this.targetV) <= 0.5) return 'CALIBRATED';
      return 'OFF_TARGET';
    }

    update(dt, vout, gameState) {
      if (gameState !== GameState.PLAYING) {
        return;
      }

      this.suppliedV = this.enabled ? vout : 0;

      if (!this.enabled || this.suppliedV < this.minV) {
        this.state = MotorState.STOPPED;
      } else if (this.suppliedV <= this.maxV) {
        this.state = MotorState.RUNNING;
      } else {
        this.state = MotorState.OVERLOAD;
      }

      let targetVel = 0;
      if (this.state === MotorState.RUNNING) {
        targetVel = 4.5 + (this.suppliedV / this.targetV) * 6.5;
      } else if (this.state === MotorState.OVERLOAD) {
        targetVel = 18 + Math.sin(this.angle * 3.7) * 4;
      }

      const accel = 1 - Math.exp(-6 * dt);
      this.angularVelocity = lerp(this.angularVelocity, targetVel, accel);
      this.angle = (this.angle + this.angularVelocity * dt) % (Math.PI * 2);
    }

    render(ctx, elapsedTime) {
      const cx = this.x;
      const cy = this.y;

      const statusColor =
        this.state === MotorState.RUNNING
          ? '#39ff88'
          : this.state === MotorState.OVERLOAD
          ? '#ff3b5c'
          : '#7da6be';

      ctx.save();

      // Mounting base & cooling fins
      ctx.fillStyle = '#0e2236';
      ctx.fillRect(cx - 46, cy - 18, 92, 18);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.38)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cx - 46, cy - 18, 92, 18);

      // Motor stator housing
      ctx.fillStyle = '#122b44';
      ctx.strokeStyle = statusColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy - 52, 34, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Spinning rotor & blades
      ctx.save();
      ctx.translate(cx, cy - 52);
      ctx.rotate(this.angle);
      ctx.strokeStyle = '#e4f6ff';
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 4; i += 1) {
        const a = (i * Math.PI) / 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * 24, Math.sin(a) * 24);
        ctx.stroke();
      }
      ctx.fillStyle = statusColor;
      ctx.beginPath();
      ctx.arc(0, 0, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Overload warning pulse
      if (this.state === MotorState.OVERLOAD) {
        const pulse = 0.35 + Math.sin(elapsedTime * 14) * 0.35;
        ctx.strokeStyle = `rgba(255, 59, 92, ${pulse.toFixed(3)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy - 52, 41, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Voltage meter bar & target display above motor
      const meterW = 84;
      const meterX = cx - meterW / 2;
      const meterY = cy - 116;

      ctx.fillStyle = 'rgba(4, 12, 22, 0.9)';
      ctx.fillRect(meterX, meterY, meterW, 22);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(meterX, meterY, meterW, 22);

      const fillRatio = clamp(this.suppliedV / 12.0, 0, 1);
      ctx.fillStyle = statusColor;
      ctx.fillRect(meterX + 3, meterY + 14, (meterW - 6) * fillRatio, 5);

      // Target voltage indicator tick on meter
      const targetRatio = clamp(this.targetV / 12.0, 0, 1);
      const targetX = meterX + 3 + (meterW - 6) * targetRatio;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(targetX - 1, meterY + 12, 2, 9);

      ctx.fillStyle = '#e4f6ff';
      ctx.font = '700 9px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(
        `${this.id} ${this.suppliedV.toFixed(1)}V / ${this.targetV.toFixed(1)}V`,
        cx,
        meterY + 10
      );

      // Calibration status & warning indicator
      const calStatus = this.getCalibrationStatus();
      const calColor =
        calStatus === 'CALIBRATED'
          ? '#39ff88'
          : calStatus === 'OVERLOAD'
          ? '#ff3b5c'
          : calStatus === 'OFF_TARGET' || calStatus === 'LOW_VOLT'
          ? '#ffb020'
          : '#7da6be';

      ctx.fillStyle = calColor;
      ctx.font = '700 9px "Cascadia Code", Consolas, monospace';
      ctx.fillText(`${this.state} // ${calStatus}`, cx, cy - 124);

      ctx.restore();
    }
  }

  /**
   * Level 2 Dual Motor Calibration Challenge with countdown timer,
   * difficulty-based time limits, attempts tracking, and success/timeout detection.
   */
  class Level2Challenge {
    constructor() {
      this.attempts = 1;
      this.difficulty = 'STANDARD';
      this.reset(false);
    }

    getTimeLimit() {
      return this.difficulty === 'HARD' ? 30 : 45;
    }

    reset(incrementAttempt = false) {
      if (incrementAttempt) {
        this.attempts += 1;
      }
      this.timeLimit = this.getTimeLimit();
      this.remainingTime = this.timeLimit;
      this.puzzleIndex = 0;
      this.holdTime = 0;
      this.completed = false;
      this.timedOut = false;
      this.victoryAnimTime = 0;
      this.puzzles = [
        { label: 'P1/3: M1 @ 4.5V±0.4V (M2 OFF - Press 2)', done: false },
        { label: 'P2/3: M2 @ 8.0V±0.3V (M1 OFF - Press 1)', done: false },
        { label: 'P3/3: Both ON & Reach Sync Pad (x=1100)', done: false },
      ];
    }

    update(dt, motors, player, vout) {
      if (this.completed) {
        this.victoryAnimTime += dt;
        return { completed: false, timedOut: false };
      }
      if (this.timedOut) {
        return { completed: false, timedOut: false };
      }

      this.remainingTime = Math.max(0, this.remainingTime - dt);
      if (this.remainingTime <= 0) {
        this.timedOut = true;
        return { completed: false, timedOut: true };
      }

      if (this.puzzleIndex === 0) {
        if (motors[0].enabled && !motors[1].enabled && Math.abs(vout - 4.5) <= 0.4) {
          this.holdTime += dt;
          if (this.holdTime >= 0.8) {
            this.puzzles[0].done = true;
            this.puzzleIndex = 1;
            this.holdTime = 0;
          }
        } else {
          this.holdTime = Math.max(0, this.holdTime - dt * 0.5);
        }
      } else if (this.puzzleIndex === 1) {
        if (motors[1].enabled && !motors[0].enabled && Math.abs(vout - 8.0) <= 0.3) {
          this.holdTime += dt;
          if (this.holdTime >= 0.8) {
            this.puzzles[1].done = true;
            this.puzzleIndex = 2;
            this.holdTime = 0;
          }
        } else {
          this.holdTime = Math.max(0, this.holdTime - dt * 0.5);
        }
      } else if (this.puzzleIndex === 2 && player) {
        const px = player.x + player.width / 2;
        const py = player.y + player.height;
        if (motors[0].enabled && motors[1].enabled && Math.abs(px - 1100) < 46 && Math.abs(py - 485) < 28) {
          this.puzzles[2].done = true;
          this.completed = true;
          return { completed: true, timedOut: false };
        }
      }

      return { completed: false, timedOut: false };
    }

    getProgressCount() {
      return this.puzzles.filter((p) => p.done).length;
    }

    getActiveLabel() {
      if (this.completed) return 'LEVEL 2 COMPLETE';
      return this.puzzles[this.puzzleIndex]?.label || '';
    }
  }

  /**
   * Level 1 Calibration Mission: guided objectives, interactive checkpoints,
   * score calculation, and completion celebration animation.
   */
  class Level1Mission {
    constructor() {
      this.reset();
    }

    reset() {
      this.level = 1;
      this.completed = false;
      this.score = 0;
      this.completionAnimTime = 0;
      this.m1HoldTime = 0;
      this.m2HoldTime = 0;
      this.checkpoints = [
        { id: 'cp1', label: 'Calibrate M1 (4.0V - 5.0V)', done: false, x: 615, y: WORLD.FLOOR_Y },
        { id: 'cp2', label: 'Calibrate M2 (7.5V - 8.5V)', done: false, x: 1585, y: WORLD.FLOOR_Y },
        { id: 'cp3', label: 'Reach Stabilization Pad (Platform B)', done: false, x: 1760, y: 455 },
      ];
    }

    update(dt, player, potentiometer, motors, sessionTime) {
      if (this.completed) {
        this.completionAnimTime += dt;
        return false;
      }

      const vout = potentiometer.getVout();

      // Checkpoint 1: M1 running within 4.0V - 5.0V
      if (!this.checkpoints[0].done) {
        if (motors[0].state === MotorState.RUNNING && vout >= 4.0 && vout <= 5.0) {
          this.m1HoldTime += dt;
          if (this.m1HoldTime >= 1.0) {
            this.checkpoints[0].done = true;
          }
        } else {
          this.m1HoldTime = Math.max(0, this.m1HoldTime - dt * 0.5);
        }
      }

      // Checkpoint 2: M2 running within 7.5V - 8.5V
      if (this.checkpoints[0].done && !this.checkpoints[1].done) {
        if (motors[1].state === MotorState.RUNNING && vout >= 7.5 && vout <= 8.5) {
          this.m2HoldTime += dt;
          if (this.m2HoldTime >= 1.0) {
            this.checkpoints[1].done = true;
          }
        } else {
          this.m2HoldTime = Math.max(0, this.m2HoldTime - dt * 0.5);
        }
      }

      // Checkpoint 3: Player reaches Stabilization Pad on Platform B
      if (this.checkpoints[0].done && this.checkpoints[1].done && !this.checkpoints[2].done) {
        const px = player.x + player.width / 2;
        const py = player.y + player.height;
        if (Math.abs(px - this.checkpoints[2].x) < 42 && Math.abs(py - this.checkpoints[2].y) < 28) {
          this.checkpoints[2].done = true;
          this.completed = true;
          const timeBonus = Math.max(0, Math.round(600 - sessionTime * 10));
          this.score = 1000 + timeBonus;
          return true;
        }
      }

      return false;
    }

    getActiveObjectiveText() {
      if (this.completed) return 'LEVEL 1 CALIBRATION COMPLETE';
      for (let i = 0; i < this.checkpoints.length; i += 1) {
        if (!this.checkpoints[i].done) {
          return `OBJ ${i + 1}/3: ${this.checkpoints[i].label}`;
        }
      }
      return 'CALIBRATION COMPLETE';
    }

    renderWorld(ctx, elapsedTime) {
      // Interactive Stabilization Pad on Platform B
      const pad = this.checkpoints[2];
      const padActive = this.checkpoints[0].done && this.checkpoints[1].done;
      const color = pad.done ? '#39ff88' : padActive ? '#00f0ff' : 'rgba(125, 166, 190, 0.35)';

      ctx.save();
      ctx.fillStyle = pad.done ? 'rgba(57, 255, 136, 0.28)' : 'rgba(0, 240, 255, 0.14)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.fillRect(pad.x - 36, pad.y - 8, 72, 8);
      ctx.strokeRect(pad.x - 36, pad.y - 8, 72, 8);

      if (padActive && !pad.done) {
        const beamH = 64 + Math.sin(elapsedTime * 4) * 8;
        const grad = ctx.createLinearGradient(pad.x, pad.y - beamH, pad.x, pad.y - 8);
        grad.addColorStop(0, 'rgba(0, 240, 255, 0)');
        grad.addColorStop(1, 'rgba(0, 240, 255, 0.32)');
        ctx.fillStyle = grad;
        ctx.fillRect(pad.x - 28, pad.y - beamH, 56, beamH - 8);
      }

      // Level completion shockwave animation
      if (this.completed) {
        const r = (this.completionAnimTime * 260) % 420;
        const alpha = Math.max(0, 1 - r / 420);
        ctx.strokeStyle = `rgba(57, 255, 136, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(WORLD.CENTER_X, 330, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /**
   * Controllable 2D sci-fi operative with physics, collisions, and procedural animations.
   */
  class Player {
    constructor() {
      this.width = 28;
      this.height = 52;
      this.reset();
    }

    reset() {
      this.x = WORLD.CENTER_X - this.width / 2;
      this.y = 536 - this.height; // Start on central calibration pedestal
      this.vx = 0;
      this.vy = 0;
      this.facing = 1;
      this.grounded = true;
      this.animTime = 0;
      this.animState = 'idle';
    }

    update(dt, input, platforms = CHAMBER_PLATFORMS) {
      const accel = this.grounded ? 2200 : 1450;
      const maxSpeed = 340;
      const friction = this.grounded ? 1900 : 350;
      const gravity = 1650;
      const jumpVelocity = -640;
      const maxFallSpeed = 980;

      // Horizontal acceleration & friction
      let moveDir = 0;
      if (input.left) moveDir -= 1;
      if (input.right) moveDir += 1;

      if (moveDir !== 0) {
        this.facing = moveDir;
        this.vx = clamp(this.vx + moveDir * accel * dt, -maxSpeed, maxSpeed);
      } else {
        if (Math.abs(this.vx) <= friction * dt) {
          this.vx = 0;
        } else {
          this.vx -= Math.sign(this.vx) * friction * dt;
        }
      }

      // Jump impulse when grounded
      if (input.jump && this.grounded) {
        this.vy = jumpVelocity;
        this.grounded = false;
      }

      // Gravity
      this.vy = Math.min(this.vy + gravity * dt, maxFallSpeed);

      // Integrate horizontal position & resolve wall collisions
      this.x += this.vx * dt;
      if (this.x < WORLD.LEFT_WALL_X) {
        this.x = WORLD.LEFT_WALL_X;
        this.vx = 0;
      } else if (this.x + this.width > WORLD.RIGHT_WALL_X) {
        this.x = WORLD.RIGHT_WALL_X - this.width;
        this.vx = 0;
      }

      // Integrate vertical position & resolve ground/platform collisions
      const prevBottom = this.y + this.height;
      this.y += this.vy * dt;
      const nextBottom = this.y + this.height;
      this.grounded = false;

      // One-way top-surface platform collision when falling
      if (this.vy >= 0) {
        for (let i = 0; i < platforms.length; i += 1) {
          const p = platforms[i];
          const overlapsX = this.x + this.width > p.x + 2 && this.x < p.x + p.w - 2;
          if (overlapsX && prevBottom <= p.y + 4 && nextBottom >= p.y) {
            this.y = p.y - this.height;
            this.vy = 0;
            this.grounded = true;
            break;
          }
        }
      }

      // Main chamber floor collision
      if (this.y + this.height >= WORLD.FLOOR_Y) {
        this.y = WORLD.FLOOR_Y - this.height;
        this.vy = 0;
        this.grounded = true;
      }

      // Animation state
      this.animTime += dt;
      if (!this.grounded) {
        this.animState = this.vy < 0 ? 'jump' : 'fall';
      } else if (Math.abs(this.vx) > 20) {
        this.animState = 'run';
      } else {
        this.animState = 'idle';
      }
    }

    render(ctx, palette) {
      const cx = this.x + this.width / 2;
      const bottomY = this.y + this.height;

      const runCycle = this.animState === 'run' ? Math.sin(this.animTime * 14) : 0;
      const idleBob = this.animState === 'idle' ? Math.sin(this.animTime * 3.2) * 1.4 : 0;

      ctx.save();
      ctx.translate(cx, bottomY);
      ctx.scale(this.facing, 1);

      // Ground contact shadow
      if (this.grounded) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
        ctx.beginPath();
        ctx.ellipse(0, 0, 14, 3.5, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Legs
      const leftLegAngle =
        this.animState === 'run'
          ? runCycle * 0.55
          : this.animState === 'jump'
          ? -0.35
          : this.animState === 'fall'
          ? 0.22
          : 0;
      const rightLegAngle =
        this.animState === 'run'
          ? -runCycle * 0.55
          : this.animState === 'jump'
          ? 0.25
          : this.animState === 'fall'
          ? -0.18
          : 0;

      this.drawLimb(ctx, -4, -18 + idleBob, 6, 18, leftLegAngle, '#14334d', palette.primary);
      this.drawLimb(ctx, 4, -18 + idleBob, 6, 18, rightLegAngle, '#1b4466', palette.primary);

      // Jetpack / Exo-pack on back
      ctx.fillStyle = '#0f273d';
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.5)';
      ctx.lineWidth = 1.2;
      ctx.fillRect(-12, -39 + idleBob, 6, 18);
      ctx.strokeRect(-12, -39 + idleBob, 6, 18);

      // Jetpack thruster glow when jumping
      if (this.animState === 'jump') {
        ctx.fillStyle = palette.secondary;
        ctx.beginPath();
        ctx.moveTo(-11, -21);
        ctx.lineTo(-7, -21);
        ctx.lineTo(-9, -11 - Math.sin(this.animTime * 40) * 3);
        ctx.closePath();
        ctx.fill();
      }

      // Torso armor
      ctx.fillStyle = '#183c5a';
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 1.5;
      ctx.fillRect(-8, -40 + idleBob, 16, 22);
      ctx.strokeRect(-8, -40 + idleBob, 16, 22);

      // Chest isotope core
      ctx.fillStyle = palette.secondary;
      ctx.beginPath();
      ctx.arc(2, -31 + idleBob, 3.2, 0, Math.PI * 2);
      ctx.fill();

      // Helmet & glowing visor
      ctx.fillStyle = '#1b4568';
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(-8, -53 + idleBob, 16, 13, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = palette.primary;
      ctx.fillRect(1, -49 + idleBob, 7, 4);

      // Front arm
      const armAngle =
        this.animState === 'run'
          ? -runCycle * 0.45
          : this.animState === 'jump'
          ? -0.6
          : 0.08;
      this.drawLimb(ctx, 2, -37 + idleBob, 5, 15, armAngle, '#1f4e73', palette.primary);

      ctx.restore();
    }

    drawLimb(ctx, x, y, w, h, angle, fill, stroke) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.1;
      ctx.fillRect(-w / 2, 0, w, h);
      ctx.strokeRect(-w / 2, 0, w, h);
      ctx.restore();
    }
  }

  /**
   * Renders the Phase 2 futuristic sci-fi Calibration Chamber world and its animated lighting.
   */
  class CalibrationChamber {
    constructor() {
      this.cameraX = 0;
      this.cameraY = 0;
      this.targetCameraX = 0;
      this.targetCameraY = 0;
      this.viewScale = 1;

      this.motes = this.createAmbientMotes(48);
      this.bubbles = this.createCoolantBubbles(24);
      this.arcSeed = 0;
    }

    createAmbientMotes(count) {
      const motes = [];
      for (let i = 0; i < count; i += 1) {
        motes.push({
          x: ((i * 197 + 73) % (WORLD.WIDTH - 240)) + 120,
          y: ((i * 131 + 41) % (WORLD.FLOOR_Y - WORLD.CEILING_Y - 60)) + WORLD.CEILING_Y + 30,
          r: 1.2 + (i % 4) * 0.65,
          speedY: 8 + (i % 5) * 4,
          phase: i * 0.85,
          hue: i % 3 === 0 ? '57, 255, 136' : '0, 240, 255',
        });
      }
      return motes;
    }

    createCoolantBubbles(count) {
      const bubbles = [];
      for (let i = 0; i < count; i += 1) {
        bubbles.push({
          tankIndex: i % 2,
          offsetX: ((i * 23) % 34) - 17,
          progress: (i * 0.137) % 1,
          speed: 0.22 + (i % 4) * 0.08,
          r: 1.8 + (i % 3) * 0.9,
        });
      }
      return bubbles;
    }

    update(dt, state, potential, gain, elapsedTime) {
      if (state === GameState.PLAYING) {
        this.arcSeed += dt * (8 + gain * 0.18);

        for (let i = 0; i < this.motes.length; i += 1) {
          const m = this.motes[i];
          m.y -= m.speedY * dt;
          m.x += Math.sin(elapsedTime * 1.4 + m.phase) * 9 * dt;
          if (m.y < WORLD.CEILING_Y + 24) {
            m.y = WORLD.FLOOR_Y - 24;
          }
        }

        for (let i = 0; i < this.bubbles.length; i += 1) {
          const b = this.bubbles[i];
          b.progress = (b.progress + b.speed * dt) % 1;
        }
      } else if (state === GameState.MENU) {
        this.arcSeed += dt * 4;
      }
    }

    updateCamera(dt, viewWidth, viewHeight, state, potential, gain, elapsedTime, playerX = WORLD.CENTER_X, instant = false) {
      const scale = clamp(viewHeight / WORLD.HEIGHT, 0.42, 1.85);
      this.viewScale = scale;

      const visibleWorldW = viewWidth / scale;
      const visibleWorldH = viewHeight / scale;

      if (visibleWorldW >= WORLD.WIDTH) {
        this.targetCameraX = (WORLD.WIDTH - visibleWorldW) * 0.5;
      } else {
        const maxCamX = WORLD.WIDTH - visibleWorldW;

        if (state === GameState.MENU) {
          const idleRatio = 0.5 + Math.sin(elapsedTime * 0.28) * 0.28;
          this.targetCameraX = clamp(idleRatio * maxCamX, 0, maxCamX);
        } else {
          // Smoothly center camera on player horizontally
          this.targetCameraX = clamp(playerX - visibleWorldW * 0.5, 0, maxCamX);
        }
      }

      // Subtle vertical framing shift driven by gain during active play
      const baseCamY = (WORLD.HEIGHT - visibleWorldH) * 0.5;
      const gainOffset = state === GameState.PLAYING ? ((50 - gain) / 50) * 10 : 0;
      this.targetCameraY = baseCamY + gainOffset;

      if (instant) {
        this.cameraX = this.targetCameraX;
        this.cameraY = this.targetCameraY;
      } else {
        const smooth = 1 - Math.exp(-7 * dt);
        this.cameraX = lerp(this.cameraX, this.targetCameraX, smooth);
        this.cameraY = lerp(this.cameraY, this.targetCameraY, smooth);
      }
    }

    getStatePalette(state, elapsedTime) {
      if (state === GameState.GAME_OVER) {
        const pulse = 0.55 + Math.sin(elapsedTime * 6) * 0.45;
        return {
          primary: '#ff3b5c',
          secondary: '#ff8a4c',
          glowRgb: '255, 59, 92',
          doorStatus: '#ff3b5c',
          lightAlpha: 0.14 * pulse + 0.06,
        };
      }
      if (state === GameState.PAUSED) {
        return {
          primary: '#ffb020',
          secondary: '#00f0ff',
          glowRgb: '255, 176, 32',
          doorStatus: '#ffb020',
          lightAlpha: 0.08,
        };
      }
      return {
        primary: '#00f0ff',
        secondary: '#39ff88',
        glowRgb: '0, 240, 255',
        doorStatus: '#39ff88',
        lightAlpha: state === GameState.PLAYING ? 0.16 : 0.11,
      };
    }

    render(ctx, viewWidth, viewHeight, state, potential, gain, elapsedTime, sessionTime, player = null, potentiometer = null, motors = [], mission = null) {
      const palette = this.getStatePalette(state, elapsedTime);

      ctx.save();
      ctx.scale(this.viewScale, this.viewScale);
      ctx.translate(-this.cameraX, -this.cameraY);

      this.drawDeepBackground(ctx, palette, elapsedTime);
      this.drawBackWalls(ctx, palette, elapsedTime, state);
      this.drawCeilingArchitecture(ctx, palette, elapsedTime, state);
      this.drawBlastDoors(ctx, palette);
      this.drawFloorAndConduits(ctx, palette, elapsedTime, state);
      this.drawPlatforms(ctx, palette);
      this.drawChamberEquipment(ctx, palette, potential, gain, elapsedTime, state);
      this.drawCentralPedestalAndPotentiometer(
        ctx,
        palette,
        potential,
        gain,
        elapsedTime,
        sessionTime,
        state,
        potentiometer
      );
      if (mission && state !== GameState.MENU) {
        mission.renderWorld(ctx, elapsedTime);
      }
      if (motors && motors.length > 0) {
        for (let i = 0; i < motors.length; i += 1) {
          motors[i].render(ctx, elapsedTime);
        }
      }
      if (player && state !== GameState.MENU) {
        player.render(ctx, palette);
      }
      this.drawAnimatedLightingAndMotes(ctx, palette, state);

      ctx.restore();
    }

    drawDeepBackground(ctx, palette, elapsedTime) {
      // Main chamber atmospheric backdrop
      const bgGrad = ctx.createLinearGradient(0, 0, 0, WORLD.HEIGHT);
      bgGrad.addColorStop(0, '#040b14');
      bgGrad.addColorStop(0.5, '#071726');
      bgGrad.addColorStop(1, '#030911');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, WORLD.WIDTH, WORLD.HEIGHT);

      // Parallax distant containment bay behind observation windows
      const parallaxOffset = this.cameraX * 0.25;
      ctx.save();
      ctx.translate(parallaxOffset, 0);

      // Distant structural grid
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.05)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = -200; x <= WORLD.WIDTH + 200; x += 64) {
        ctx.moveTo(x, WORLD.CEILING_Y);
        ctx.lineTo(x, WORLD.FLOOR_Y);
      }
      for (let y = WORLD.CEILING_Y; y <= WORLD.FLOOR_Y; y += 64) {
        ctx.moveTo(-200, y);
        ctx.lineTo(WORLD.WIDTH + 200, y);
      }
      ctx.stroke();

      // Distant glowing reactor silhouettes
      const towerXs = [360, 760, 1100, 1440, 1840];
      for (let i = 0; i < towerXs.length; i += 1) {
        const tx = towerXs[i];
        ctx.fillStyle = 'rgba(8, 28, 46, 0.72)';
        ctx.fillRect(tx - 26, 120, 52, 430);
        const coreGlow = 0.14 + Math.sin(elapsedTime * 1.5 + i) * 0.05;
        ctx.fillStyle = `rgba(${palette.glowRgb}, ${coreGlow.toFixed(3)})`;
        ctx.fillRect(tx - 6, 150, 12, 370);
      }

      ctx.restore();
    }

    drawBackWalls(ctx, palette, elapsedTime, state) {
      // Armored bulkhead wall sections with recessed observation windows
      const bayPositions = [220, 620, 1020, 1420, 1820];

      for (let i = 0; i < bayPositions.length; i += 1) {
        const bx = bayPositions[i];
        const bw = 340;

        // Upper bulkhead plate
        ctx.fillStyle = '#091827';
        ctx.fillRect(bx, WORLD.CEILING_Y, bw, 110);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.18)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx + 4, WORLD.CEILING_Y + 6, bw - 8, 98);

        // Observation window cutout
        const winY = WORLD.CEILING_Y + 122;
        const winH = 225;
        ctx.fillStyle = 'rgba(3, 12, 22, 0.45)';
        ctx.fillRect(bx + 14, winY, bw - 28, winH);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
        ctx.lineWidth = 2;
        ctx.strokeRect(bx + 14, winY, bw - 28, winH);

        // Window mullion ribs
        ctx.strokeStyle = 'rgba(13, 38, 61, 0.9)';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(bx + bw * 0.5, winY);
        ctx.lineTo(bx + bw * 0.5, winY + winH);
        ctx.stroke();

        // Lower wall panel below windows
        const lowY = winY + winH + 10;
        const lowH = WORLD.FLOOR_Y - lowY;
        ctx.fillStyle = '#0a1929';
        ctx.fillRect(bx, lowY, bw, lowH);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.14)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx + 4, lowY + 4, bw - 8, lowH - 8);

        // Neon horizontal data conduit strip
        const pulseX = state === GameState.PAUSED ? 0 : (elapsedTime * 110 + i * 70) % (bw - 40);
        ctx.fillStyle = 'rgba(0, 240, 255, 0.18)';
        ctx.fillRect(bx + 18, lowY + 26, bw - 36, 4);
        ctx.fillStyle = palette.primary;
        ctx.fillRect(bx + 18 + pulseX, lowY + 25, 28, 6);

        // Ventilation louver grilles
        ctx.fillStyle = '#050d16';
        ctx.fillRect(bx + 24, lowY + 54, 72, 68);
        ctx.strokeStyle = 'rgba(125, 166, 190, 0.28)';
        ctx.lineWidth = 1;
        for (let gy = lowY + 62; gy < lowY + 116; gy += 8) {
          ctx.beginPath();
          ctx.moveTo(bx + 30, gy);
          ctx.lineTo(bx + 90, gy);
          ctx.stroke();
        }
      }

      // Vertical heavy structural columns separating bays
      const colXs = [180, 580, 980, 1380, 1780, 2000];
      for (let i = 0; i < colXs.length; i += 1) {
        const cx = colXs[i];
        ctx.fillStyle = '#0d2135';
        ctx.fillRect(cx - 18, WORLD.CEILING_Y, 36, WORLD.FLOOR_Y - WORLD.CEILING_Y);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.24)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(cx - 18, WORLD.CEILING_Y, 36, WORLD.FLOOR_Y - WORLD.CEILING_Y);

        // Vertical neon column accent
        ctx.fillStyle = palette.primary;
        ctx.globalAlpha = 0.72;
        ctx.fillRect(cx - 2, WORLD.CEILING_Y + 34, 4, WORLD.FLOOR_Y - WORLD.CEILING_Y - 68);
        ctx.globalAlpha = 1;
      }

      // Outer containment walls (far left and far right)
      this.drawOuterContainmentWall(ctx, 0, 110, palette);
      this.drawOuterContainmentWall(ctx, WORLD.WIDTH - 110, 110, palette);
    }

    drawOuterContainmentWall(ctx, x, w, palette) {
      ctx.fillStyle = '#081523';
      ctx.fillRect(x, 0, w, WORLD.HEIGHT);
      ctx.strokeStyle = palette.primary;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 6, 8, w - 12, WORLD.HEIGHT - 16);
      ctx.globalAlpha = 1;

      // Rivet / panel seams
      ctx.fillStyle = '#0e2438';
      for (let py = 80; py < WORLD.FLOOR_Y; py += 90) {
        ctx.fillRect(x + 16, py, w - 32, 68);
      }
    }

    drawCeilingArchitecture(ctx, palette, elapsedTime, state) {
      // Heavy overhead ceiling bulkhead
      ctx.fillStyle = '#071320';
      ctx.fillRect(0, 0, WORLD.WIDTH, WORLD.CEILING_Y);

      ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, WORLD.CEILING_Y);
      ctx.lineTo(WORLD.WIDTH, WORLD.CEILING_Y);
      ctx.stroke();

      // Overhead gantry truss & power pipes
      ctx.fillStyle = '#0c1f32';
      ctx.fillRect(110, 14, WORLD.WIDTH - 220, 18);

      ctx.strokeStyle = 'rgba(57, 255, 136, 0.3)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(110, 42);
      ctx.lineTo(WORLD.WIDTH - 110, 42);
      ctx.stroke();

      // Truss diagonals
      ctx.strokeStyle = 'rgba(125, 166, 190, 0.22)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let x = 120; x < WORLD.WIDTH - 150; x += 48) {
        ctx.moveTo(x, 14);
        ctx.lineTo(x + 24, 32);
        ctx.lineTo(x + 48, 14);
      }
      ctx.stroke();

      // Ceiling light emitter housings
      const lampXs = [360, 740, 1100, 1460, 1840];
      for (let i = 0; i < lampXs.length; i += 1) {
        const lx = lampXs[i];
        ctx.fillStyle = '#112a42';
        ctx.fillRect(lx - 34, WORLD.CEILING_Y - 10, 68, 16);
        ctx.fillStyle = state === GameState.GAME_OVER ? '#ff3b5c' : '#9ef8ff';
        ctx.fillRect(lx - 24, WORLD.CEILING_Y + 2, 48, 5);

        // Subtle warning beacon pulse on ceiling
        if (state === GameState.GAME_OVER) {
          const blink = 0.4 + Math.sin(elapsedTime * 8 + i) * 0.4;
          ctx.fillStyle = `rgba(255, 59, 92, ${blink.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(lx, WORLD.CEILING_Y + 12, 8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    drawBlastDoors(ctx, palette) {
      this.drawSingleBlastDoor(ctx, 110, WORLD.FLOOR_Y - 210, 96, 210, 'BAY-01', palette);
      this.drawSingleBlastDoor(ctx, WORLD.WIDTH - 206, WORLD.FLOOR_Y - 210, 96, 210, 'BAY-03', palette);
    }

    drawSingleBlastDoor(ctx, x, y, w, h, label, palette) {
      ctx.save();

      // Outer armored frame
      ctx.fillStyle = '#0c1f31';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);

      // Inner recessed door leaves
      const pad = 10;
      const innerW = w - pad * 2;
      const innerH = h - pad - 18;
      ctx.fillStyle = '#07121e';
      ctx.fillRect(x + pad, y + 18, innerW, innerH);

      // Center interlocking seam
      ctx.strokeStyle = '#183b58';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + w / 2, y + 18);
      ctx.lineTo(x + w / 2, y + 18 + innerH);
      ctx.stroke();

      // Diagonal chevron seal bars
      ctx.strokeStyle = 'rgba(255, 176, 32, 0.42)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x + pad + 8, y + 54);
      ctx.lineTo(x + w / 2 - 4, y + 72);
      ctx.moveTo(x + w - pad - 8, y + 54);
      ctx.lineTo(x + w / 2 + 4, y + 72);
      ctx.stroke();

      // Hydraulic lock bolts
      ctx.fillStyle = '#1b3e5c';
      ctx.fillRect(x + pad + 4, y + 115, 14, 24);
      ctx.fillRect(x + w - pad - 18, y + 115, 14, 24);

      // Door status light bar
      ctx.fillStyle = palette.doorStatus;
      ctx.shadowColor = palette.doorStatus;
      ctx.shadowBlur = 10;
      ctx.fillRect(x + w / 2 - 22, y + 6, 44, 6);
      ctx.shadowBlur = 0;

      // Bay label
      ctx.fillStyle = '#7da6be';
      ctx.font = '700 10px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, x + w / 2, y - 8);

      ctx.restore();
    }

    drawFloorAndConduits(ctx, palette, elapsedTime, state) {
      const floorH = WORLD.HEIGHT - WORLD.FLOOR_Y;

      // Main floor deck
      const floorGrad = ctx.createLinearGradient(0, WORLD.FLOOR_Y, 0, WORLD.HEIGHT);
      floorGrad.addColorStop(0, '#0f253a');
      floorGrad.addColorStop(0.25, '#091726');
      floorGrad.addColorStop(1, '#040b12');
      ctx.fillStyle = floorGrad;
      ctx.fillRect(0, WORLD.FLOOR_Y, WORLD.WIDTH, floorH);

      // Top glowing deck rail
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(110, WORLD.FLOOR_Y);
      ctx.lineTo(WORLD.WIDTH - 110, WORLD.FLOOR_Y);
      ctx.stroke();

      // Floor plate seams & hazard stripes
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.16)';
      ctx.lineWidth = 1;
      for (let x = 140; x < WORLD.WIDTH - 140; x += 80) {
        ctx.beginPath();
        ctx.moveTo(x, WORLD.FLOOR_Y);
        ctx.lineTo(x - 24, WORLD.HEIGHT);
        ctx.stroke();
      }

      // Sub-floor transparent coolant conduit channel
      const pipeY = WORLD.FLOOR_Y + 34;
      ctx.fillStyle = '#03080e';
      ctx.fillRect(150, pipeY, WORLD.WIDTH - 300, 28);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
      ctx.strokeRect(150, pipeY, WORLD.WIDTH - 300, 28);

      // Animated energy pulses inside sub-floor pipe
      ctx.fillStyle = palette.secondary;
      ctx.globalAlpha = 0.3;
      ctx.fillRect(154, pipeY + 10, WORLD.WIDTH - 308, 8);
      ctx.globalAlpha = 0.9;

      const pulseBase = state === GameState.PAUSED ? 0 : (elapsedTime * 190) % 240;
      for (let x = 160 + pulseBase; x < WORLD.WIDTH - 180; x += 240) {
        ctx.fillStyle = palette.primary;
        ctx.fillRect(x, pipeY + 8, 42, 12);
      }
      ctx.globalAlpha = 1;

      // Floor grating cutouts
      ctx.fillStyle = 'rgba(125, 166, 190, 0.22)';
      for (let x = 164; x < WORLD.WIDTH - 164; x += 18) {
        ctx.fillRect(x, pipeY + 2, 6, 24);
      }
    }

    drawPlatforms(ctx, palette) {
      // Left and right elevated laboratory platforms
      this.drawElevatedPlatform(ctx, 270, 455, 340, 18, palette, 'PLATFORM A');
      this.drawElevatedPlatform(ctx, 1590, 455, 340, 18, palette, 'PLATFORM B');
    }

    drawElevatedPlatform(ctx, x, y, w, h, palette, label) {
      ctx.save();

      // Support struts down to floor
      const strutPositions = [x + 36, x + w - 36];
      ctx.strokeStyle = '#15344f';
      ctx.lineWidth = 8;
      for (let i = 0; i < strutPositions.length; i += 1) {
        const sx = strutPositions[i];
        ctx.beginPath();
        ctx.moveTo(sx, y + h);
        ctx.lineTo(sx, WORLD.FLOOR_Y);
        ctx.stroke();

        // Diagonal gusset brace
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(sx, y + h + 38);
        ctx.lineTo(sx + (i === 0 ? 34 : -34), y + h);
        ctx.stroke();
        ctx.lineWidth = 8;
      }

      // Platform underside girder
      ctx.fillStyle = '#0c1f31';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.42)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, y, w, h);

      // Glowing neon edge strip
      ctx.fillStyle = palette.primary;
      ctx.fillRect(x + 4, y + 2, w - 8, 3);

      // Safety railing posts & top bar
      ctx.strokeStyle = 'rgba(125, 166, 190, 0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + 6, y - 28);
      ctx.lineTo(x + w - 6, y - 28);
      for (let px = x + 6; px <= x + w - 6; px += 65) {
        ctx.moveTo(px, y);
        ctx.lineTo(px, y - 28);
      }
      ctx.stroke();

      // Platform stencil
      ctx.fillStyle = 'rgba(125, 166, 190, 0.55)';
      ctx.font = '700 10px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, x + w / 2, y + 13);

      ctx.restore();
    }

    drawChamberEquipment(ctx, palette, potential, gain, elapsedTime, state) {
      // Isotope Coolant Tanks on left & right platforms
      this.drawCoolantTank(ctx, 330, 455, 0, palette, gain);
      this.drawCoolantTank(ctx, 1870, 455, 1, palette, gain);

      // Oscilloscope / Telemetry Consoles on platforms
      this.drawTelemetryConsole(ctx, 480, 455, palette, potential, gain, elapsedTime, state);
      this.drawTelemetryConsole(ctx, 1660, 455, palette, potential, gain, elapsedTime, state);

      // High-Voltage Capacitor Coils flanking the central chamber
      this.drawCapacitorTower(ctx, 730, WORLD.FLOOR_Y, 175, palette, gain, elapsedTime, state, 0);
      this.drawCapacitorTower(ctx, 1470, WORLD.FLOOR_Y, 175, palette, gain, elapsedTime, state, 1);
    }

    drawCoolantTank(ctx, cx, baseY, tankIndex, palette, gain) {
      const tankW = 54;
      const tankH = 126;
      const topY = baseY - tankH;

      ctx.save();

      // Tank cap & base collars
      ctx.fillStyle = '#132d46';
      ctx.fillRect(cx - tankW / 2 - 4, baseY - 16, tankW + 8, 16);
      ctx.fillRect(cx - tankW / 2 - 4, topY, tankW + 8, 14);

      // Glass cylinder housing
      ctx.fillStyle = 'rgba(6, 24, 38, 0.85)';
      ctx.fillRect(cx - tankW / 2, topY + 14, tankW, tankH - 30);

      // Glowing isotope coolant fluid level responding subtly to gain
      const fluidRatio = 0.48 + (gain / 100) * 0.35;
      const fluidH = (tankH - 34) * fluidRatio;
      const fluidY = baseY - 16 - fluidH;

      const fluidGrad = ctx.createLinearGradient(0, fluidY, 0, baseY - 16);
      fluidGrad.addColorStop(0, 'rgba(57, 255, 136, 0.58)');
      fluidGrad.addColorStop(1, 'rgba(0, 240, 255, 0.38)');
      ctx.fillStyle = fluidGrad;
      ctx.fillRect(cx - tankW / 2 + 4, fluidY, tankW - 8, fluidH);

      // Rising animated bubbles inside coolant
      ctx.fillStyle = 'rgba(220, 255, 245, 0.78)';
      for (let i = 0; i < this.bubbles.length; i += 1) {
        const b = this.bubbles[i];
        if (b.tankIndex !== tankIndex) continue;
        const by = baseY - 20 - b.progress * (fluidH - 8);
        if (by > fluidY + 4) {
          ctx.beginPath();
          ctx.arc(cx + b.offsetX, by, b.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Cylinder glass highlight & outline
      ctx.strokeStyle = palette.primary;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cx - tankW / 2, topY + 14, tankW, tankH - 30);
      ctx.globalAlpha = 1;

      ctx.restore();
    }

    drawTelemetryConsole(ctx, cx, baseY, palette, potential, gain, elapsedTime, state) {
      ctx.save();

      // Console pedestal & angled monitor housing
      ctx.fillStyle = '#0e2236';
      ctx.fillRect(cx - 28, baseY - 52, 56, 52);
      ctx.fillStyle = '#14314c';
      ctx.fillRect(cx - 46, baseY - 104, 92, 56);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.48)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cx - 46, baseY - 104, 92, 56);

      // Screen backdrop
      const sx = cx - 40;
      const sy = baseY - 98;
      const sw = 80;
      const sh = 42;
      ctx.fillStyle = '#030d17';
      ctx.fillRect(sx, sy, sw, sh);

      // Live animated oscilloscope waveform
      ctx.strokeStyle = state === GameState.GAME_OVER ? '#ff3b5c' : palette.secondary;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      const freq = 0.14 + (potential / 100) * 0.18;
      const amp = 4 + (gain / 100) * 11;
      const phase = state === GameState.PAUSED ? 0 : elapsedTime * 5;
      for (let px = 0; px <= sw; px += 3) {
        const py = sy + sh / 2 + Math.sin(px * freq + phase) * amp;
        if (px === 0) ctx.moveTo(sx + px, py);
        else ctx.lineTo(sx + px, py);
      }
      ctx.stroke();

      // Blinking LED indicators
      for (let i = 0; i < 4; i += 1) {
        const on = ((Math.floor(elapsedTime * 3) + i) % 3) === 0;
        ctx.fillStyle = on ? palette.primary : 'rgba(0, 240, 255, 0.2)';
        ctx.fillRect(cx - 18 + i * 10, baseY - 40, 6, 4);
      }

      ctx.restore();
    }

    drawCapacitorTower(ctx, cx, floorY, height, palette, gain, elapsedTime, state, index) {
      ctx.save();
      const baseW = 54;

      // Armored base unit
      ctx.fillStyle = '#0e2235';
      ctx.fillRect(cx - baseW / 2, floorY - 36, baseW, 36);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cx - baseW / 2, floorY - 36, baseW, 36);

      // Central insulator shaft
      ctx.fillStyle = '#122c44';
      ctx.fillRect(cx - 9, floorY - height, 18, height - 36);

      // Stacked glowing insulator coils
      for (let y = floorY - 56; y >= floorY - height + 30; y -= 22) {
        ctx.fillStyle = '#173a59';
        ctx.fillRect(cx - 21, y, 42, 9);
        ctx.fillStyle = palette.primary;
        ctx.globalAlpha = 0.7;
        ctx.fillRect(cx - 17, y + 3, 34, 3);
        ctx.globalAlpha = 1;
      }

      // Top plasma emitter sphere
      const orbY = floorY - height - 10;
      const orbRadius = 15;
      ctx.fillStyle = '#0b2238';
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, orbY, orbRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Core plasma glow
      const orbGlow = ctx.createRadialGradient(cx, orbY, 2, cx, orbY, orbRadius * 2.2);
      orbGlow.addColorStop(0, `rgba(${palette.glowRgb}, 0.85)`);
      orbGlow.addColorStop(1, `rgba(${palette.glowRgb}, 0)`);
      ctx.fillStyle = orbGlow;
      ctx.beginPath();
      ctx.arc(cx, orbY, orbRadius * 2.2, 0, Math.PI * 2);
      ctx.fill();

      // Procedural electrical arc between capacitor emitter and central rig pylon
      if (state === GameState.PLAYING || state === GameState.MENU) {
        const targetX = index === 0 ? WORLD.CENTER_X - 190 : WORLD.CENTER_X + 190;
        const targetY = 340;
        this.drawElectricalArc(ctx, cx, orbY, targetX, targetY, palette, gain, index);
      }

      ctx.restore();
    }

    drawElectricalArc(ctx, x1, y1, x2, y2, palette, gain, seedOffset) {
      const segments = 9;
      const jitter = 8 + (gain / 100) * 14;

      ctx.save();
      ctx.strokeStyle = palette.primary;
      ctx.shadowColor = palette.primary;
      ctx.shadowBlur = 10;
      ctx.lineWidth = 1.6;
      ctx.globalAlpha = 0.72;

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      for (let i = 1; i < segments; i += 1) {
        const t = i / segments;
        const px = lerp(x1, x2, t);
        const py = lerp(y1, y2, t);
        const wave = Math.sin(this.arcSeed * 3.1 + i * 2.7 + seedOffset * 4.2) * jitter;
        const waveX = Math.cos(this.arcSeed * 2.4 + i * 1.9) * (jitter * 0.35);
        ctx.lineTo(px + waveX, py + wave);
      }
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
    }

    drawCentralPedestalAndPotentiometer(
      ctx,
      palette,
      potential,
      gain,
      elapsedTime,
      sessionTime,
      state,
      potentiometer
    ) {
      const cx = WORLD.CENTER_X;
      const cy = 330;
      const radius = 148;

      ctx.save();

      // Stepped central armored pedestal anchored to chamber floor
      ctx.fillStyle = '#0c1f32';
      ctx.fillRect(cx - 210, WORLD.FLOOR_Y - 34, 420, 34);
      ctx.fillStyle = '#112a42';
      ctx.fillRect(cx - 160, WORLD.FLOOR_Y - 64, 320, 30);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - 210, WORLD.FLOOR_Y - 34, 420, 34);
      ctx.strokeRect(cx - 160, WORLD.FLOOR_Y - 64, 320, 30);

      // Twin vertical containment pylons holding the central Potentiometer Rig
      const pylonOffsets = [-190, 190];
      for (let i = 0; i < pylonOffsets.length; i += 1) {
        const px = cx + pylonOffsets[i];
        ctx.fillStyle = '#0e2438';
        ctx.fillRect(px - 14, 210, 28, WORLD.FLOOR_Y - 244);
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px - 14, 210, 28, WORLD.FLOOR_Y - 244);

        // Emitter node facing outer capacitors
        ctx.fillStyle = palette.secondary;
        ctx.beginPath();
        ctx.arc(px, 340, 6, 0, Math.PI * 2);
        ctx.fill();
      }

      // Support struts connecting pedestal to central dial housing
      ctx.strokeStyle = '#194060';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(cx - 110, WORLD.FLOOR_Y - 64);
      ctx.lineTo(cx - 72, cy + radius * 0.72);
      ctx.moveTo(cx + 110, WORLD.FLOOR_Y - 64);
      ctx.lineTo(cx + 72, cy + radius * 0.72);
      ctx.stroke();

      // Central Potentiometer Rig (Phase 1 core visualization preserved & integrated)
      ctx.translate(cx, cy);

      // Outer backing halo
      const halo = ctx.createRadialGradient(0, 0, radius * 0.3, 0, 0, radius + 48);
      halo.addColorStop(0, `rgba(${palette.glowRgb}, 0.14)`);
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, radius + 48, 0, Math.PI * 2);
      ctx.fill();

      // Outer segmented containment ring
      const rotationAngle =
        state === GameState.PLAYING
          ? sessionTime * 0.4
          : state === GameState.MENU
          ? elapsedTime * 0.15
          : 0;

      ctx.save();
      ctx.rotate(rotationAngle);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.34)';
      ctx.lineWidth = 2;
      ctx.setLineDash([14, 10]);
      ctx.beginPath();
      ctx.arc(0, 0, radius + 18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Potentiometer dial arc (-225 deg to +45 deg) — Resistor Track
      const startAngle = Math.PI * 0.75;
      const endAngle = Math.PI * 2.25;
      const totalSpan = endAngle - startAngle;

      // Carbon/wire-wound resistor track substrate
      ctx.strokeStyle = 'rgba(125, 166, 190, 0.24)';
      ctx.lineWidth = 16;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, radius, startAngle, endAngle);
      ctx.stroke();

      // Wire-wound resistor coil segments along the track
      ctx.strokeStyle = 'rgba(255, 176, 32, 0.28)';
      ctx.lineWidth = 10;
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.arc(0, 0, radius, startAngle, endAngle);
      ctx.stroke();
      ctx.setLineDash([]);

      // Active Potential Arc (R2 energized portion)
      const valueRatio = potentiometer ? potentiometer.wiperPos : potential / 100;
      const activeAngle = startAngle + totalSpan * valueRatio;

      ctx.strokeStyle = palette.primary;
      ctx.shadowColor = palette.primary;
      ctx.shadowBlur = state === GameState.PLAYING ? 16 : 8;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(0, 0, radius, startAngle, activeAngle);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Terminal Lugs (GND at startAngle, +Vin at endAngle)
      const gndX = Math.cos(startAngle) * radius;
      const gndY = Math.sin(startAngle) * radius;
      const vinX = Math.cos(endAngle) * radius;
      const vinY = Math.sin(endAngle) * radius;

      ctx.fillStyle = '#183c5a';
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(gndX, gndY, 8, 0, Math.PI * 2);
      ctx.arc(vinX, vinY, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#7da6be';
      ctx.font = '700 10px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('0kΩ GND', gndX - 18, gndY + 20);
      ctx.fillText('10kΩ +12V', vinX + 20, vinY + 20);

      // Calibrated resistance scale tick marks & labels (0kΩ, 2.5kΩ, 5kΩ, 7.5kΩ, 10kΩ)
      const tickCount = 20;
      const scaleLabels = { 0: '0k', 5: '2.5k', 10: '5k', 15: '7.5k', 20: '10k' };
      for (let i = 0; i <= tickCount; i += 1) {
        const tickRatio = i / tickCount;
        const angle = startAngle + totalSpan * tickRatio;
        const isMajor = i % 5 === 0;
        const innerR = radius - (isMajor ? 24 : 16);
        const outerR = radius - 10;

        ctx.strokeStyle =
          tickRatio <= valueRatio ? palette.secondary : 'rgba(125, 166, 190, 0.38)';
        ctx.lineWidth = isMajor ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * innerR, Math.sin(angle) * innerR);
        ctx.lineTo(Math.cos(angle) * outerR, Math.sin(angle) * outerR);
        ctx.stroke();

        if (scaleLabels[i]) {
          const labelR = radius + 22;
          ctx.fillStyle = tickRatio <= valueRatio ? '#e4f6ff' : '#7da6be';
          ctx.font = '700 9px "Cascadia Code", Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(scaleLabels[i], Math.cos(angle) * labelR, Math.sin(angle) * labelR);
        }
      }

      // Inner Isotope Core Ring responding to Gain
      const gainRadius = radius * (0.28 + (gain / 100) * 0.28);
      const pulse = state === GameState.PLAYING ? Math.sin(elapsedTime * 4) * 2.5 : 0;

      ctx.fillStyle =
        state === GameState.GAME_OVER
          ? 'rgba(255, 59, 92, 0.18)'
          : 'rgba(57, 255, 136, 0.14)';
      ctx.strokeStyle = palette.secondary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(16, gainRadius + pulse), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Potentiometer Wiper Arm & Draggable Contact Head
      const wiperX = Math.cos(activeAngle) * radius;
      const wiperY = Math.sin(activeAngle) * radius;

      ctx.strokeStyle = '#e4f6ff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(wiperX, wiperY);
      ctx.stroke();

      // Draggable wiper contact node on resistor track
      ctx.fillStyle = potentiometer?.isDragging ? '#ffffff' : palette.secondary;
      ctx.strokeStyle = '#071320';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(wiperX, wiperY, potentiometer?.isDragging ? 11 : 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Center Hub
      ctx.fillStyle = '#071320';
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Real-Time Voltage Division & Resistance Readouts
      const r1k = potentiometer ? (potentiometer.getR1() / 1000).toFixed(2) : '5.00';
      const r2k = potentiometer ? (potentiometer.getR2() / 1000).toFixed(2) : '5.00';
      const vout = potentiometer ? potentiometer.getVout().toFixed(2) : '6.00';

      ctx.fillStyle = '#e4f6ff';
      ctx.font = '700 20px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`Vout ${vout}V`, 0, radius * 0.62);

      ctx.fillStyle = palette.secondary;
      ctx.font = '600 11px "Cascadia Code", Consolas, monospace';
      ctx.fillText(
        `WIPER ${(valueRatio * 100).toFixed(1)}%  |  R1:${r1k}kΩ  R2:${r2k}kΩ`,
        0,
        radius * 0.80
      );

      ctx.fillStyle = '#7da6be';
      ctx.font = '600 10px "Cascadia Code", Consolas, monospace';
      ctx.fillText(`DRAG WIPER or Q/E  |  GAIN ${gain.toFixed(0)}%`, 0, radius * 0.96);

      ctx.restore();
    }

    drawAnimatedLightingAndMotes(ctx, palette, state) {
      // Volumetric overhead spotlight cones
      const lampXs = [360, 740, 1100, 1460, 1840];
      for (let i = 0; i < lampXs.length; i += 1) {
        const lx = lampXs[i];
        const coneGrad = ctx.createLinearGradient(lx, WORLD.CEILING_Y, lx, WORLD.FLOOR_Y);
        coneGrad.addColorStop(0, `rgba(${palette.glowRgb}, ${palette.lightAlpha.toFixed(3)})`);
        coneGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

        ctx.fillStyle = coneGrad;
        ctx.beginPath();
        ctx.moveTo(lx - 26, WORLD.CEILING_Y + 6);
        ctx.lineTo(lx + 26, WORLD.CEILING_Y + 6);
        ctx.lineTo(lx + 145, WORLD.FLOOR_Y);
        ctx.lineTo(lx - 145, WORLD.FLOOR_Y);
        ctx.closePath();
        ctx.fill();
      }

      // Floating ambient dust / ionized motes
      if (state !== GameState.GAME_OVER) {
        for (let i = 0; i < this.motes.length; i += 1) {
          const m = this.motes[i];
          ctx.fillStyle = `rgba(${m.hue}, 0.55)`;
          ctx.beginPath();
          ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  /**
   * Level 2 Dual Motor Station environment with industrial machinery,
   * two motor platforms, electrical busbars, control panels, and interactive doors.
   */
  class DualMotorStation {
    constructor() {
      this.cameraX = 0;
      this.cameraY = 0;
      this.targetCameraX = 0;
      this.targetCameraY = 0;
      this.viewScale = 1;
      this.leftDoorOpen = 0;
      this.rightDoorOpen = 0;
    }

    update(dt, state, player) {
      if (state !== GameState.PLAYING || !player) return;
      const px = player.x + player.width / 2;
      const leftTarget = Math.abs(px - 158) < 120 ? 1 : 0;
      const rightTarget = Math.abs(px - 2042) < 120 ? 1 : 0;
      const smooth = 1 - Math.exp(-8 * dt);
      this.leftDoorOpen = lerp(this.leftDoorOpen, leftTarget, smooth);
      this.rightDoorOpen = lerp(this.rightDoorOpen, rightTarget, smooth);
    }

    updateCamera(dt, viewWidth, viewHeight, state, gain, elapsedTime, playerX = WORLD.CENTER_X, instant = false) {
      const scale = clamp(viewHeight / WORLD.HEIGHT, 0.42, 1.85);
      this.viewScale = scale;
      const visibleWorldW = viewWidth / scale;
      const visibleWorldH = viewHeight / scale;

      if (visibleWorldW >= WORLD.WIDTH) {
        this.targetCameraX = (WORLD.WIDTH - visibleWorldW) * 0.5;
      } else {
        const maxCamX = WORLD.WIDTH - visibleWorldW;
        this.targetCameraX = clamp(playerX - visibleWorldW * 0.5, 0, maxCamX);
      }

      const baseCamY = (WORLD.HEIGHT - visibleWorldH) * 0.5;
      this.targetCameraY = baseCamY + (state === GameState.PLAYING ? ((50 - gain) / 50) * 8 : 0);

      if (instant) {
        this.cameraX = this.targetCameraX;
        this.cameraY = this.targetCameraY;
      } else {
        const smooth = 1 - Math.exp(-7 * dt);
        this.cameraX = lerp(this.cameraX, this.targetCameraX, smooth);
        this.cameraY = lerp(this.cameraY, this.targetCameraY, smooth);
      }
    }

    render(ctx, viewWidth, viewHeight, state, potential, gain, elapsedTime, sessionTime, player, potentiometer, motors) {
      const palette = {
        primary: state === GameState.GAME_OVER ? '#ff3b5c' : '#ff9d2e',
        secondary: '#b46cff',
        glowRgb: state === GameState.GAME_OVER ? '255, 59, 92' : '255, 157, 46',
      };

      ctx.save();
      ctx.scale(this.viewScale, this.viewScale);
      ctx.translate(-this.cameraX, -this.cameraY);

      // Industrial dark slate backdrop
      const bg = ctx.createLinearGradient(0, 0, 0, WORLD.HEIGHT);
      bg.addColorStop(0, '#0c0b14');
      bg.addColorStop(0.55, '#151324');
      bg.addColorStop(1, '#080910');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, WORLD.WIDTH, WORLD.HEIGHT);

      // Rotating background industrial turbines
      const turbineXs = [450, 1100, 1750];
      for (let i = 0; i < turbineXs.length; i += 1) {
        ctx.save();
        ctx.translate(turbineXs[i], 250);
        ctx.rotate(elapsedTime * (i % 2 === 0 ? 0.6 : -0.6));
        ctx.strokeStyle = 'rgba(180, 108, 255, 0.14)';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(0, 0, 96, 0, Math.PI * 2);
        for (let b = 0; b < 6; b += 1) {
          const a = (b * Math.PI) / 3;
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * 92, Math.sin(a) * 92);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Floor
      ctx.fillStyle = '#121320';
      ctx.fillRect(0, WORLD.FLOOR_Y, WORLD.WIDTH, WORLD.HEIGHT - WORLD.FLOOR_Y);
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(110, WORLD.FLOOR_Y);
      ctx.lineTo(WORLD.WIDTH - 110, WORLD.FLOOR_Y);
      ctx.stroke();

      // Overhead electrical busbar connecting Central Console to both Motor Platforms
      ctx.strokeStyle = 'rgba(255, 157, 46, 0.45)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(450, 410);
      ctx.lineTo(450, 130);
      ctx.lineTo(1750, 130);
      ctx.lineTo(1750, 410);
      ctx.stroke();

      // Motor Platforms & Central Catwalk
      for (let i = 0; i < STATION_PLATFORMS.length; i += 1) {
        const p = STATION_PLATFORMS[i];
        ctx.fillStyle = '#1b1a2e';
        ctx.fillRect(p.x, p.y, p.w, p.h);
        ctx.strokeStyle = palette.primary;
        ctx.lineWidth = 2;
        ctx.strokeRect(p.x, p.y, p.w, p.h);
      }

      // Interactive Sector Doors
      this.drawInteractiveDoor(ctx, 110, WORLD.FLOOR_Y - 200, 92, 200, this.leftDoorOpen, 'SEC-A', palette);
      this.drawInteractiveDoor(ctx, WORLD.WIDTH - 202, WORLD.FLOOR_Y - 200, 92, 200, this.rightDoorOpen, 'SEC-B', palette);

      // Potentiometer Console & Twin Motors
      if (motors) {
        for (let i = 0; i < motors.length; i += 1) {
          motors[i].render(ctx, elapsedTime);
        }
      }
      if (player && state !== GameState.MENU) {
        player.render(ctx, palette);
      }

      ctx.restore();
    }

    drawInteractiveDoor(ctx, x, y, w, h, openAmount, label, palette) {
      ctx.save();
      ctx.fillStyle = '#141322';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = palette.secondary;
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);

      const leafH = (h - 20) * (1 - openAmount * 0.85);
      ctx.fillStyle = '#23203b';
      ctx.fillRect(x + 8, y + 12, w - 16, leafH);

      ctx.fillStyle = openAmount > 0.4 ? '#39ff88' : palette.primary;
      ctx.font = '700 10px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, x + w / 2, y - 8);
      ctx.restore();
    }
  }

  /**
   * Level 3 Friction Laboratory with interconnected rooms, mechanical platforms,
   * movable friction crate, animated machinery, and functional doors.
   */
  class FrictionLaboratory {
    constructor() {
      this.cameraX = 0;
      this.cameraY = 0;
      this.targetCameraX = 0;
      this.targetCameraY = 0;
      this.viewScale = 1;
      this.reset();
    }

    reset() {
      this.door1Open = 0;
      this.door2Open = 0;
      this.crate = { x: 820, y: WORLD.FLOOR_Y - 48, w: 48, h: 48, vx: 0 };
      this.gateOpen = 0;
    }

    update(dt, state, player, vout) {
      if (state !== GameState.PLAYING || !player) return;

      const px = player.x + player.width / 2;
      const smooth = 1 - Math.exp(-8 * dt);
      this.door1Open = lerp(this.door1Open, Math.abs(px - 750) < 110 ? 1 : 0, smooth);
      this.door2Open = lerp(this.door2Open, Math.abs(px - 1450) < 110 ? 1 : 0, smooth);
      this.gateOpen = lerp(this.gateOpen, vout >= 6.0 ? 1 : 0, smooth);

      // Movable friction crate pushed by player
      const c = this.crate;
      const playerBottom = player.y + player.height;
      if (playerBottom > c.y + 4 && player.y < c.y + c.h) {
        if (player.x + player.width > c.x && player.x < c.x + c.w) {
          c.vx = player.vx * 0.75;
        }
      }
      c.x = clamp(c.x + c.vx * dt, WORLD.LEFT_WALL_X + 20, WORLD.RIGHT_WALL_X - c.w - 20);
      c.vx *= Math.exp(-8 * dt);
    }

    updateCamera(dt, viewWidth, viewHeight, state, gain, playerX = WORLD.CENTER_X, instant = false) {
      const scale = clamp(viewHeight / WORLD.HEIGHT, 0.42, 1.85);
      this.viewScale = scale;
      const visibleWorldW = viewWidth / scale;
      const visibleWorldH = viewHeight / scale;

      if (visibleWorldW >= WORLD.WIDTH) {
        this.targetCameraX = (WORLD.WIDTH - visibleWorldW) * 0.5;
      } else {
        const maxCamX = WORLD.WIDTH - visibleWorldW;
        this.targetCameraX = clamp(playerX - visibleWorldW * 0.5, 0, maxCamX);
      }

      const baseCamY = (WORLD.HEIGHT - visibleWorldH) * 0.5;
      this.targetCameraY = baseCamY + (state === GameState.PLAYING ? ((50 - gain) / 50) * 8 : 0);

      if (instant) {
        this.cameraX = this.targetCameraX;
        this.cameraY = this.targetCameraY;
      } else {
        const smooth = 1 - Math.exp(-7 * dt);
        this.cameraX = lerp(this.cameraX, this.targetCameraX, smooth);
        this.cameraY = lerp(this.cameraY, this.targetCameraY, smooth);
      }
    }

    render(ctx, viewWidth, viewHeight, state, elapsedTime, player, motors) {
      const palette = {
        primary: state === GameState.GAME_OVER ? '#ff3b5c' : '#00e5a3',
        secondary: '#ffbe3b',
      };

      ctx.save();
      ctx.scale(this.viewScale, this.viewScale);
      ctx.translate(-this.cameraX, -this.cameraY);

      // Titanium/teal lab backdrop
      const bg = ctx.createLinearGradient(0, 0, 0, WORLD.HEIGHT);
      bg.addColorStop(0, '#091318');
      bg.addColorStop(0.55, '#11222b');
      bg.addColorStop(1, '#070e12');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, WORLD.WIDTH, WORLD.HEIGHT);

      // Room dividers & labels
      const rooms = [
        { x: 425, label: 'LAB-A // TEST BAY' },
        { x: 1100, label: 'LAB-B // FRICTION CORE' },
        { x: 1775, label: 'LAB-C // DYNAMO' },
      ];
      ctx.fillStyle = 'rgba(0, 229, 163, 0.25)';
      ctx.font = '700 13px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'center';
      for (let i = 0; i < rooms.length; i += 1) {
        ctx.fillText(rooms[i].label, rooms[i].x, 110);
      }

      // Floor & friction roller track
      ctx.fillStyle = '#0e1b22';
      ctx.fillRect(0, WORLD.FLOOR_Y, WORLD.WIDTH, WORLD.HEIGHT - WORLD.FLOOR_Y);
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(110, WORLD.FLOOR_Y);
      ctx.lineTo(WORLD.WIDTH - 110, WORLD.FLOOR_Y);
      ctx.stroke();

      // Mechanical platforms
      for (let i = 0; i < LAB_PLATFORMS.length; i += 1) {
        const p = LAB_PLATFORMS[i];
        ctx.fillStyle = '#162b36';
        ctx.fillRect(p.x, p.y, p.w, p.h);
        ctx.strokeStyle = palette.secondary;
        ctx.lineWidth = 2;
        ctx.strokeRect(p.x, p.y, p.w, p.h);
      }

      // Functional inter-room doors
      this.drawLabDoor(ctx, 720, WORLD.FLOOR_Y - 190, 60, 190, this.door1Open, palette);
      this.drawLabDoor(ctx, 1420, WORLD.FLOOR_Y - 190, 60, 190, this.door2Open, palette);

      // Movable friction crate
      const c = this.crate;
      ctx.fillStyle = '#243c4a';
      ctx.fillRect(c.x, c.y, c.w, c.h);
      ctx.strokeStyle = palette.secondary;
      ctx.lineWidth = 2;
      ctx.strokeRect(c.x, c.y, c.w, c.h);

      if (motors) {
        for (let i = 0; i < motors.length; i += 1) {
          motors[i].render(ctx, elapsedTime);
        }
      }
      if (player && state !== GameState.MENU) {
        player.render(ctx, palette);
      }

      ctx.restore();
    }

    drawLabDoor(ctx, x, y, w, h, openAmount, palette) {
      ctx.save();
      ctx.fillStyle = '#0d1920';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);

      const leafH = (h - 16) * (1 - openAmount * 0.88);
      ctx.fillStyle = '#1a323f';
      ctx.fillRect(x + 6, y + 8, w - 12, leafH);
      ctx.restore();
    }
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
        levelCompleteScreen: document.getElementById('levelCompleteScreen'),
        levelScoreReadout: document.getElementById('levelScoreReadout'),
        nextLevelButton: document.getElementById('nextLevelButton'),
        levelRestartButton: document.getElementById('levelRestartButton'),
        muteButton: document.getElementById('muteButton'),
        volumeSlider: document.getElementById('volumeSlider'),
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

      // Phase 2-13 Subsystems
      this.currentLevel = 1;
      this.sound = new SoundEngine();
      this.chamber = new CalibrationChamber();
      this.station = new DualMotorStation();
      this.lab = new FrictionLaboratory();
      this.player = new Player();
      this.potentiometer = new HalfLifePotentiometer(12.0, 10000);
      this.mission = new Level1Mission();
      this.level2Challenge = new Level2Challenge();
      this.motors = [
        new ElectricMotor({
          id: 'M1',
          label: 'INTAKE',
          x: 615,
          y: WORLD.FLOOR_Y,
          targetV: 4.5,
          minV: 3.5,
          maxV: 6.5,
        }),
        new ElectricMotor({
          id: 'M2',
          label: 'EXHAUST',
          x: 1585,
          y: WORLD.FLOOR_Y,
          targetV: 8.0,
          minV: 7.0,
          maxV: 10.0,
        }),
      ];

      // Keyboard state
      this.pressedKeys = new Set();

      // Bound handlers
      this.handleResize = this.resizeCanvas.bind(this);
      this.handleKeyDown = this.onKeyDown.bind(this);
      this.handleKeyUp = this.onKeyUp.bind(this);
      this.handleBlur = this.onWindowBlur.bind(this);
      this.handlePointerDown = this.onPointerDown.bind(this);
      this.handlePointerMove = this.onPointerMove.bind(this);
      this.handlePointerUp = this.onPointerUp.bind(this);
      this.handleTouchStart = this.onTouchStart.bind(this);
      this.handleTouchMove = this.onTouchMove.bind(this);
      this.handleTouchEnd = this.onTouchEnd.bind(this);
      this.loop = this.gameLoop.bind(this);
    }

    /**
     * Initialize canvas sizing, UI listeners, keyboard controls, and start the render loop.
     */
    init() {
      this.resizeCanvas();
      this.bindEvents();
      this.setState(GameState.MENU);
      this.chamber.updateCamera(
        0,
        this.width,
        this.height,
        this.state,
        this.potential,
        this.gain,
        this.elapsedTime,
        this.player.x + this.player.width / 2,
        true
      );
      this.rafId = window.requestAnimationFrame(this.loop);
    }

    bindEvents() {
      window.addEventListener('resize', this.handleResize);
      window.addEventListener('keydown', this.handleKeyDown);
      window.addEventListener('keyup', this.handleKeyUp);
      window.addEventListener('blur', this.handleBlur);
      this.canvas.addEventListener('mousedown', this.handlePointerDown);
      window.addEventListener('mousemove', this.handlePointerMove);
      window.addEventListener('mouseup', this.handlePointerUp);
      this.canvas.addEventListener('touchstart', this.handleTouchStart, { passive: false });
      window.addEventListener('touchmove', this.handleTouchMove, { passive: false });
      window.addEventListener('touchend', this.handleTouchEnd);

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
        this.elements.restartButton.addEventListener('click', () => {
          this.startGame(this.currentLevel, true);
        });
      }
      if (this.elements.gameOverMenuButton) {
        this.elements.gameOverMenuButton.addEventListener('click', () => {
          this.setState(GameState.MENU);
        });
      }
      if (this.elements.levelRestartButton) {
        this.elements.levelRestartButton.addEventListener('click', () => this.startGame());
      }
      if (this.elements.nextLevelButton) {
        this.elements.nextLevelButton.addEventListener('click', () => {
          this.startGame(this.currentLevel + 1);
        });
      }
      if (this.elements.muteButton) {
        this.elements.muteButton.addEventListener('click', () => {
          const muted = this.sound.toggleMute();
          this.elements.muteButton.textContent = muted ? 'AUDIO: OFF' : 'AUDIO: ON';
        });
      }
      if (this.elements.volumeSlider) {
        this.elements.volumeSlider.addEventListener('input', (e) => {
          this.sound.setVolume(Number(e.target.value) / 100);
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

      if (this.chamber) {
        this.chamber.updateCamera(
          0,
          this.width,
          this.height,
          this.state,
          this.potential,
          this.gain,
          this.elapsedTime,
          this.player.x + this.player.width / 2,
          true
        );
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
      if (nextState === GameState.PLAYING) {
        this.sound.startMusic();
      } else {
        this.sound.stopMusic();
      }
      this.syncUI();
    }

    startGame(level = 1, isRetry = false) {
      this.currentLevel = level;
      this.potential = 50;
      this.gain = 50;
      this.sessionTime = 0;
      this.player.reset();
      this.potentiometer.reset();
      this.mission.reset();
      this.mission.level = level;
      this.level2Challenge.reset(level === 2 && isRetry);

      if (level === 3) {
        this.lab.reset();
        this.player.y = 400 - this.player.height;
        this.motors[0].x = 420;
        this.motors[0].y = 440;
        this.motors[1].x = 1760;
        this.motors[1].y = 440;
      } else if (level === 2) {
        this.player.y = 485 - this.player.height;
        this.motors[0].x = 450;
        this.motors[0].y = 410;
        this.motors[1].x = 1750;
        this.motors[1].y = 410;
      } else {
        this.motors[0].x = 615;
        this.motors[0].y = WORLD.FLOOR_Y;
        this.motors[1].x = 1585;
        this.motors[1].y = WORLD.FLOOR_Y;
      }

      for (let i = 0; i < this.motors.length; i += 1) {
        this.motors[i].reset();
      }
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
      if (this.container) {
        this.container.dataset.state = this.state;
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
      if (this.elements.levelCompleteScreen) {
        this.elements.levelCompleteScreen.hidden =
          !(this.state === GameState.PLAYING && this.mission.completed);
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

      if (this.state === GameState.PLAYING && !event.repeat) {
        if (code === 'KeyM') {
          const muted = this.sound.toggleMute();
          if (this.elements.muteButton) {
            this.elements.muteButton.textContent = muted ? 'AUDIO: OFF' : 'AUDIO: ON';
          }
          return;
        }
        if (code === 'Digit1') {
          this.motors[0].toggle();
          this.sound.playMotorToggle(this.motors[0].enabled);
          return;
        }
        if (code === 'Digit2') {
          this.motors[1].toggle();
          this.sound.playMotorToggle(this.motors[1].enabled);
          return;
        }
        if (code === 'KeyZ') {
          this.motors[0].adjustTarget(-0.5);
          return;
        }
        if (code === 'KeyX') {
          this.motors[0].adjustTarget(0.5);
          return;
        }
        if (code === 'KeyC') {
          this.motors[1].adjustTarget(-0.5);
          return;
        }
        if (code === 'KeyV') {
          this.motors[1].adjustTarget(0.5);
          return;
        }
      }

      this.pressedKeys.add(code);
    }

    onKeyUp(event) {
      this.pressedKeys.delete(event.code);
    }

    clientToWorld(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      return {
        x: sx / this.chamber.viewScale + this.chamber.cameraX,
        y: sy / this.chamber.viewScale + this.chamber.cameraY,
      };
    }

    onPointerDown(event) {
      if (this.state !== GameState.PLAYING) return;
      const worldPt = this.clientToWorld(event.clientX, event.clientY);
      if (this.potentiometer.hitTest(worldPt.x, worldPt.y)) {
        this.potentiometer.isDragging = true;
        this.potentiometer.setFromWorldPoint(worldPt.x, worldPt.y);
      }
    }

    onPointerMove(event) {
      if (!this.potentiometer.isDragging || this.state !== GameState.PLAYING) return;
      const worldPt = this.clientToWorld(event.clientX, event.clientY);
      this.potentiometer.setFromWorldPoint(worldPt.x, worldPt.y);
      this.sound.playPotentiometerTick();
    }

    onPointerUp() {
      this.potentiometer.isDragging = false;
    }

    onTouchStart(event) {
      if (this.state !== GameState.PLAYING || event.touches.length === 0) return;
      const touch = event.touches[0];
      const worldPt = this.clientToWorld(touch.clientX, touch.clientY);
      if (this.potentiometer.hitTest(worldPt.x, worldPt.y)) {
        event.preventDefault();
        this.potentiometer.isDragging = true;
        this.potentiometer.setFromWorldPoint(worldPt.x, worldPt.y);
      }
    }

    onTouchMove(event) {
      if (!this.potentiometer.isDragging || this.state !== GameState.PLAYING || event.touches.length === 0) {
        return;
      }
      event.preventDefault();
      const touch = event.touches[0];
      const worldPt = this.clientToWorld(touch.clientX, touch.clientY);
      this.potentiometer.setFromWorldPoint(worldPt.x, worldPt.y);
    }

    onTouchEnd() {
      this.potentiometer.isDragging = false;
    }

    onWindowBlur() {
      this.pressedKeys.clear();
      this.potentiometer.isDragging = false;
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
     * Update active game simulation, keyboard controls, and Calibration Chamber camera.
     */
    update(dt) {
      this.elapsedTime += dt;

      if (this.state === GameState.PLAYING) {
        this.sessionTime += dt;
        this.sweepOffset = (this.sweepOffset + dt * 55) % this.height;

        const adjustRate = 48;
        const left = this.isAnyKeyPressed(['ArrowLeft', 'KeyA']);
        const right = this.isAnyKeyPressed(['ArrowRight', 'KeyD']);
        const up = this.isAnyKeyPressed(['ArrowUp', 'KeyW']);
        const down = this.isAnyKeyPressed(['ArrowDown', 'KeyS']);
        const jump = this.isAnyKeyPressed(['ArrowUp', 'KeyW', 'Space']);

        const activePlatforms =
          this.currentLevel === 3
            ? LAB_PLATFORMS
            : this.currentLevel === 2
            ? STATION_PLATFORMS
            : CHAMBER_PLATFORMS;
        this.player.update(dt, { left, right, jump }, activePlatforms);

        let horizontalDelta = 0;
        if (left) horizontalDelta -= 1;
        if (right) horizontalDelta += 1;

        let verticalDelta = 0;
        if (up) verticalDelta += 1;
        if (down) verticalDelta -= 1;

        const fineMode = this.isAnyKeyPressed(['ShiftLeft', 'ShiftRight']);
        const wiperSpeed = fineMode ? 0.08 : 0.45;
        const wiperLeft =
          this.isAnyKeyPressed(['KeyQ', 'BracketLeft']) ||
          (fineMode && this.isAnyKeyPressed(['ArrowLeft']));
        const wiperRight =
          this.isAnyKeyPressed(['KeyE', 'BracketRight']) ||
          (fineMode && this.isAnyKeyPressed(['ArrowRight']));

        if (wiperLeft) {
          this.potentiometer.nudge(-wiperSpeed * dt);
          this.sound.playPotentiometerTick();
        }
        if (wiperRight) {
          this.potentiometer.nudge(wiperSpeed * dt);
          this.sound.playPotentiometerTick();
        }

        this.potentiometer.update(dt);
        this.potential = this.potentiometer.wiperPos * 100;

        const vout = this.potentiometer.getVout();
        for (let i = 0; i < this.motors.length; i += 1) {
          this.motors[i].update(dt, vout, this.state);
        }

        if (this.currentLevel === 2) {
          const l2Result = this.level2Challenge.update(dt, this.motors, this.player, vout);
          if (l2Result.timedOut) {
            this.setState(GameState.GAME_OVER);
            return;
          }
          if (l2Result.completed) {
            if (this.elements.levelScoreReadout) {
              const timeBonus = Math.round(this.level2Challenge.remainingTime * 25);
              const attemptBonus = Math.max(0, 300 - (this.level2Challenge.attempts - 1) * 100);
              const score = 1500 + timeBonus + attemptBonus;
              this.elements.levelScoreReadout.textContent =
                `LEVEL 2 COMPLETE // SCORE: ${score} // ATTEMPTS: ${this.level2Challenge.attempts}`;
            }
            this.mission.completed = true;
            this.sound.playCompletionFanfare();
            this.syncUI();
          }
        } else {
          const justCompleted = this.mission.update(
            dt,
            this.player,
            this.potentiometer,
            this.motors,
            this.sessionTime
          );
          if (justCompleted) {
            if (this.elements.levelScoreReadout) {
              this.elements.levelScoreReadout.textContent =
                `SCORE: ${this.mission.score} // TIME: ${this.sessionTime.toFixed(1)}s`;
            }
            this.sound.playCompletionFanfare();
            this.syncUI();
          }
        }

        if (verticalDelta !== 0) {
          this.gain = clamp(this.gain + verticalDelta * adjustRate * dt, 0, 100);
        }

        this.updateTelemetryReadout();

        if (this.elements.activeInputReadout) {
          const activeLabels = [];
          if (left) activeLabels.push('LEFT');
          if (right) activeLabels.push('RIGHT');
          if (jump) activeLabels.push('JUMP');
          if (down) activeLabels.push('DOWN');
          this.elements.activeInputReadout.textContent =
            activeLabels.length > 0 ? activeLabels.join(' + ') : 'READY';
        }
      }

      if (this.currentLevel === 3) {
        this.lab.update(dt, this.state, this.player, this.potentiometer.getVout());
        this.lab.updateCamera(
          dt,
          this.width,
          this.height,
          this.state,
          this.gain,
          this.player.x + this.player.width / 2
        );
      } else if (this.currentLevel === 2) {
        this.station.update(dt, this.state, this.player);
        this.station.updateCamera(
          dt,
          this.width,
          this.height,
          this.state,
          this.gain,
          this.elapsedTime,
          this.player.x + this.player.width / 2
        );
      } else {
        this.chamber.update(dt, this.state, this.potential, this.gain, this.elapsedTime);
        this.chamber.updateCamera(
          dt,
          this.width,
          this.height,
          this.state,
          this.potential,
          this.gain,
          this.elapsedTime,
          this.player.x + this.player.width / 2
        );
      }
    }

    /**
     * Render Calibration Chamber environment and screen-space telemetry HUD.
     */
    render() {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;

      ctx.clearRect(0, 0, w, h);

      if (this.currentLevel === 3) {
        this.lab.render(
          ctx,
          w,
          h,
          this.state,
          this.elapsedTime,
          this.player,
          this.motors
        );
      } else if (this.currentLevel === 2) {
        this.station.render(
          ctx,
          w,
          h,
          this.state,
          this.potential,
          this.gain,
          this.elapsedTime,
          this.sessionTime,
          this.player,
          this.potentiometer,
          this.motors
        );
      } else {
        this.chamber.render(
          ctx,
          w,
          h,
          this.state,
          this.potential,
          this.gain,
          this.elapsedTime,
          this.sessionTime,
          this.player,
          this.potentiometer,
          this.motors,
          this.mission
        );
      }

      this.drawScanLine(ctx, w);
      this.drawCanvasTelemetry(ctx, w, h);
    }

    drawScanLine(ctx, w) {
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

    drawCanvasTelemetry(ctx, w, h) {
      ctx.save();
      ctx.fillStyle = 'rgba(125, 166, 190, 0.9)';
      ctx.font = '12px "Cascadia Code", Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('SYS // G1553 CALIBRATION CHAMBER', 36, 22);
      ctx.fillText(`MODE // ${this.state}`, 36, 40);

      ctx.textAlign = 'right';
      ctx.fillText(`UPTIME // ${this.sessionTime.toFixed(1)}s`, w - 36, 22);
      ctx.fillText(`CAM_X // ${Math.round(this.chamber.cameraX)}`, w - 36, 40);

      if (this.state === GameState.PLAYING) {
        ctx.textAlign = 'center';
        if (this.currentLevel === 2) {
          const t = this.level2Challenge.remainingTime.toFixed(1);
          const prog = this.level2Challenge.getProgressCount();
          ctx.fillStyle = this.level2Challenge.remainingTime <= 10 ? '#ff3b5c' : '#ff9d2e';
          ctx.fillText(
            `L2 TIMER: ${t}s | ATTEMPTS: ${this.level2Challenge.attempts} | ${prog}/3 | ${this.level2Challenge.getActiveLabel()}`,
            w / 2,
            22
          );
        } else {
          ctx.fillStyle = '#39ff88';
          ctx.fillText(this.mission.getActiveObjectiveText(), w / 2, 22);
        }

        ctx.fillStyle = 'rgba(0, 240, 255, 0.8)';
        ctx.fillText(
          'A/D: MOVE | W/SPACE: JUMP | DRAG/Q/E: WIPER | 1/2: MOTORS | P/ESC: PAUSE',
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
