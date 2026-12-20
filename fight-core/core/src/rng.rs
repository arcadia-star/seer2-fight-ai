/// Deterministic Mulberry32 PRNG matching the JS DSL engine bit-for-bit.
#[derive(Debug, Clone)]
pub struct DeterministicRng {
    pub initial_seed: u32,
    pub state: u32,
    pub calls: u64,
}

impl DeterministicRng {
    pub fn new(seed: u32) -> Self {
        let initial = if seed == 0 { 1 } else { seed };
        Self {
            initial_seed: initial,
            state: initial,
            calls: 0,
        }
    }

    /// Advance state and return an unsigned 32-bit integer.
    pub fn next_u32(&mut self) -> u32 {
        self.calls += 1;
        self.state = self.state.wrapping_add(0x6D2B79F5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }

    /// Return integer in [min, max] inclusive.
    pub fn rand_range(&mut self, min_val: f64, max_val: f64) -> i32 {
        let lo = min_val.floor() as i64;
        let hi = max_val.floor() as i64;
        if hi <= lo {
            return lo as i32;
        }
        let span = (hi - lo + 1) as u64;
        let offset = (self.next_u32() as u64) % span;
        (lo + offset as i64) as i32
    }

    /// Return true with `rate`% probability (`0..99` roll < rate).
    pub fn rand100(&mut self, rate: f64) -> bool {
        let roll = (self.next_u32() % 100) as f64;
        roll < rate
    }
}
