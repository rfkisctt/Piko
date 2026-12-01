// Real spectrum of whatever Windows is playing.
//
// WASAPI loopback gives us a copy of the mixed output stream; a short FFT over
// that window turns into the five bars in the notch. Nothing here invents a
// rhythm: if the song has no bass, the centre bar stays low.

use rustfft::{num_complex::Complex, FftPlanner};
use std::collections::VecDeque;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use wasapi::{initialize_mta, Direction, SampleType, ShareMode};

const BARS: usize = 5;
const FFT_SIZE: usize = 1024;
const EMIT_EVERY: Duration = Duration::from_millis(33);

/// Bands are log-spaced across the musical range, low on the left.
const BAND_EDGES: [f32; BARS + 1] = [40.0, 160.0, 500.0, 1600.0, 5000.0, 14000.0];

pub fn start(app: AppHandle) {
    thread::spawn(move || loop {
        if let Err(error) = run(&app) {
            eprintln!("piko: spectrum unavailable: {error}");
            // the output device can change (headphones plugged in, etc.)
            thread::sleep(Duration::from_secs(5));
        } else {
            return;
        }
    });
}

fn run(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let _ = initialize_mta();

    // A capture client opened on the *render* device is a loopback stream: it
    // hears exactly what the speakers hear.
    let device = wasapi::get_default_device(&Direction::Render)?;
    let mut client = device.get_iaudioclient()?;
    // Shared mode only promises to accept the device's own mix format. Asking
    // for 48 kHz float stereo made initialize_client fail on a 44.1 kHz or
    // 24-bit output, the thread then restarted every five seconds, and the
    // bars sat at their floor for the whole session — a visualiser that never
    // heard a note.
    let format = client.get_mixformat()?;
    let channels = format.get_nchannels().max(1) as usize;
    let sample_rate = format.get_samplespersec() as f32;
    let sample_type = format.get_subformat().unwrap_or(SampleType::Float);
    let bytes_per_sample = (format.get_bitspersample() as usize / 8).clamp(1, 4);
    client.initialize_client(&format, 0, &Direction::Capture, &ShareMode::Shared, true)?;
    let capture = client.get_audiocaptureclient()?;
    let event = client.set_get_eventhandle()?;
    client.start_stream()?;

    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(FFT_SIZE);
    let hann: Vec<f32> = (0..FFT_SIZE)
        .map(|i| {
            let x = std::f32::consts::PI * i as f32 / (FFT_SIZE - 1) as f32;
            x.sin() * x.sin()
        })
        .collect();

    let edges: Vec<usize> = BAND_EDGES
        .iter()
        .map(|hz| ((hz / sample_rate) * FFT_SIZE as f32).round() as usize)
        .collect();

    let mut bytes: VecDeque<u8> = VecDeque::new();
    let mut samples: VecDeque<f32> = VecDeque::with_capacity(FFT_SIZE * 4);
    let mut buffer: Vec<Complex<f32>> = vec![Complex::new(0.0, 0.0); FFT_SIZE];
    let mut smoothed = [0.0f32; BARS];
    let mut peak = 0.02f32;
    let mut last_emit = Instant::now() - EMIT_EVERY;

    loop {
        let frames = capture.get_next_nbr_frames()?.unwrap_or(0);
        if frames > 0 {
            capture.read_from_device_to_deque(&mut bytes)?;
        }

        while bytes.len() >= bytes_per_sample * channels {
            let mut mono = 0.0f32;
            for _ in 0..channels {
                let mut word = [0u8; 4];
                for byte in word.iter_mut().take(bytes_per_sample) {
                    *byte = bytes.pop_front().unwrap_or(0);
                }
                mono += match sample_type {
                    SampleType::Float => f32::from_le_bytes(word),
                    // Integer captures are normalised to -1..1 so the FFT sees
                    // the same scale whatever the endpoint is set to.
                    SampleType::Int => match bytes_per_sample {
                        2 => i16::from_le_bytes([word[0], word[1]]) as f32 / 32768.0,
                        3 => {
                            (i32::from_le_bytes([0, word[0], word[1], word[2]]) >> 8) as f32
                                / 8_388_608.0
                        }
                        _ => i32::from_le_bytes(word) as f32 / 2_147_483_648.0,
                    },
                };
            }
            samples.push_back(mono / channels as f32);
        }
        while samples.len() > FFT_SIZE * 2 {
            samples.pop_front();
        }

        if frames == 0 {
            let _ = event.wait_for_event(8);
        }

        if samples.len() >= FFT_SIZE && last_emit.elapsed() >= EMIT_EVERY {
            let skip = samples.len() - FFT_SIZE;
            for (index, slot) in buffer.iter_mut().enumerate() {
                let value = samples.get(skip + index).copied().unwrap_or(0.0);
                *slot = Complex::new(value * hann[index], 0.0);
            }
            fft.process(&mut buffer);

            let mut energies = [0.0f32; BARS];
            for bar in 0..BARS {
                let from = edges[bar].max(1);
                let to = edges[bar + 1].max(from + 1).min(FFT_SIZE / 2);
                let mut sum = 0.0f32;
                for bin in from..to {
                    sum += buffer[bin].norm_sqr();
                }
                energies[bar] = (sum / (to - from) as f32).sqrt();
            }

            // One shared auto-gain so a quiet track still moves the bars, with a
            // slow decay so the display settles instead of flickering.
            let loudest = energies.iter().cloned().fold(0.0f32, f32::max);
            peak = (peak * 0.92).max(loudest).max(0.015);
            let levels: Vec<f32> = energies
                .iter()
                .enumerate()
                .map(|(bar, energy)| {
                    let value = (energy / peak).clamp(0.0, 1.0).powf(0.72);
                    // fast attack, fast release: a drum hit is not a rectangle,
                    // and the bars ease between packets on the JS side, so a slow
                    // decay here would double up and read as lag behind the sound.
                    let previous = smoothed[bar];
                    let next = if value > previous {
                        previous + (value - previous) * 0.8
                    } else {
                        previous + (value - previous) * 0.5
                    };
                    smoothed[bar] = next;
                    (next * 1000.0).round() / 1000.0
                })
                .collect();

            let _ = app.emit("piko://spectrum", levels);
            last_emit = Instant::now();
        }

        if frames == 0 {
            thread::sleep(Duration::from_millis(4));
        }
    }
}
