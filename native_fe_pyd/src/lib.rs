use pyo3::buffer::PyBuffer;
use pyo3::exceptions::{PyRuntimeError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::PyBytes;

use fe_core::{BeamMode, FeInput, FeSystem as CoreFeSystem};

#[pyclass]
pub struct FeSystem {
    inner: CoreFeSystem,
    n_beams: usize,
}

#[pymethods]
impl FeSystem {
    #[staticmethod]
    #[pyo3(signature = (nodes_xyz, beam_conn, beam_props, shell_conn, shell_props, fixed_mask, diaph_offsets, diaph_masters, diaph_slaves, shell_formulation="allman_qm6", keep_k_red=false))]
    fn assemble_condense_factor(
        py: Python<'_>,
        nodes_xyz: PyBuffer<f64>,
        beam_conn: PyBuffer<i32>,
        beam_props: PyBuffer<f64>,
        shell_conn: PyBuffer<i32>,
        shell_props: PyBuffer<f64>,
        fixed_mask: PyBuffer<u8>,
        diaph_offsets: PyBuffer<i32>,
        diaph_masters: PyBuffer<i32>,
        diaph_slaves: PyBuffer<i32>,
        shell_formulation: &str,
        keep_k_red: bool,
    ) -> PyResult<Self> {
        let use_allman_qm6 = shell_formulation.trim().to_ascii_lowercase() != "mitc4";
        let nodes = nodes_xyz.to_vec(py)?;
        let b_conn = beam_conn.to_vec(py)?;
        let b_props = beam_props.to_vec(py)?;
        let s_conn = shell_conn.to_vec(py)?;
        let s_props = shell_props.to_vec(py)?;
        let fixed_in = fixed_mask.to_vec(py)?;
        let d_off = diaph_offsets.to_vec(py)?;
        let d_mas = diaph_masters.to_vec(py)?;
        let d_slv = diaph_slaves.to_vec(py)?;

        let n_beams = b_conn.len() / 2;
        let inner = CoreFeSystem::assemble_condense_factor(FeInput {
            nodes_xyz: &nodes,
            beam_conn: &b_conn,
            beam_props: &b_props,
            shell_conn: &s_conn,
            shell_props: &s_props,
            fixed_mask: &fixed_in,
            diaph_offsets: &d_off,
            diaph_masters: &d_mas,
            diaph_slaves: &d_slv,
            beam_mode: BeamMode::BackendEuler,
            use_allman_qm6,
            keep_k_red,
        })
        .map_err(|e| PyRuntimeError::new_err(e))?;

        Ok(Self { inner, n_beams })
    }

    #[getter]
    fn ndof(&self) -> usize {
        self.inner.ndof
    }

    #[getter]
    fn nf(&self) -> usize {
        self.inner.nf
    }

    #[getter]
    fn nnz_lower(&self) -> usize {
        self.inner.nnz_lower
    }

    #[getter]
    fn assemble_sec(&self) -> f64 {
        self.inner.assemble_sec
    }

    #[getter]
    fn factor_sec(&self) -> f64 {
        self.inner.factor_sec
    }

    fn solve_full_cases<'py>(
        &self,
        py: Python<'py>,
        f_cases_f64: PyBuffer<f64>,
        nrhs: usize,
    ) -> PyResult<Bound<'py, PyBytes>> {
        let f_vec = f_cases_f64.to_vec(py)?;
        let mut u_full = vec![0.0f64; self.inner.ndof * nrhs];
        self.inner
            .solve_full_cases_into(&f_vec, nrhs, &mut u_full)
            .map_err(|e| PyValueError::new_err(e))?;
        let raw = unsafe {
            std::slice::from_raw_parts(u_full.as_ptr() as *const u8, u_full.len() * 8)
        };
        Ok(PyBytes::new(py, raw))
    }

    fn solve_red_batch<'py>(
        &self,
        py: Python<'py>,
        rhs_f64: PyBuffer<f64>,
        nrhs: usize,
    ) -> PyResult<Bound<'py, PyBytes>> {
        let mut b = rhs_f64.to_vec(py)?;
        self.inner
            .solve_red_batch_inplace(&mut b, nrhs)
            .map_err(|e| PyValueError::new_err(e))?;
        let raw = unsafe { std::slice::from_raw_parts(b.as_ptr() as *const u8, b.len() * 8) };
        Ok(PyBytes::new(py, raw))
    }

    fn matmul_kred<'py>(
        &self,
        py: Python<'py>,
        x_f64: PyBuffer<f64>,
        nrhs: usize,
    ) -> PyResult<Bound<'py, PyBytes>> {
        let x = x_f64.to_vec(py)?;
        let mut y = vec![0.0f64; self.inner.nf * nrhs];
        self.inner
            .matmul_kred(&x, nrhs, &mut y)
            .map_err(|e| PyValueError::new_err(e))?;
        let raw = unsafe { std::slice::from_raw_parts(y.as_ptr() as *const u8, y.len() * 8) };
        Ok(PyBytes::new(py, raw))
    }

    fn matmul_mred<'py>(
        &self,
        py: Python<'py>,
        m_nodal_f64: PyBuffer<f64>,
        v_f64: PyBuffer<f64>,
        nrhs: usize,
    ) -> PyResult<Bound<'py, PyBytes>> {
        let m_nodal = m_nodal_f64.to_vec(py)?;
        let v = v_f64.to_vec(py)?;
        let mut out = vec![0.0f64; self.inner.nf * nrhs];
        self.inner
            .matmul_mred(&m_nodal, &v, nrhs, &mut out)
            .map_err(|e| PyValueError::new_err(e))?;
        let raw = unsafe { std::slice::from_raw_parts(out.as_ptr() as *const u8, out.len() * 8) };
        Ok(PyBytes::new(py, raw))
    }

    fn expand_u<'py>(
        &self,
        py: Python<'py>,
        u_red_f64: PyBuffer<f64>,
    ) -> PyResult<Bound<'py, PyBytes>> {
        let u_red = u_red_f64.to_vec(py)?;
        let mut out = vec![0.0f64; self.inner.ndof];
        self.inner
            .expand_u(&u_red, &mut out)
            .map_err(|e| PyValueError::new_err(e))?;
        let raw = unsafe { std::slice::from_raw_parts(out.as_ptr() as *const u8, out.len() * 8) };
        Ok(PyBytes::new(py, raw))
    }

    fn beam_local_forces<'py>(
        &self,
        py: Python<'py>,
        u_full_f64: PyBuffer<f64>,
    ) -> PyResult<Bound<'py, PyBytes>> {
        let u_full = u_full_f64.to_vec(py)?;
        let mut out = vec![0.0f32; self.n_beams * 12];
        self.inner
            .beam_local_forces_f32(&u_full, &mut out)
            .map_err(|e| PyValueError::new_err(e))?;
        let raw = unsafe { std::slice::from_raw_parts(out.as_ptr() as *const u8, out.len() * 4) };
        Ok(PyBytes::new(py, raw))
    }

    fn fixed_reaction_sums(
        &self,
        py: Python<'_>,
        u_full_f64: PyBuffer<f64>,
        f_full_f64: PyBuffer<f64>,
    ) -> PyResult<(f64, f64, f64)> {
        let u_full = u_full_f64.to_vec(py)?;
        let f_full = f_full_f64.to_vec(py)?;
        let [rx, ry, rz] = self
            .inner
            .fixed_reaction_sums(&u_full, &f_full)
            .map_err(|e| PyValueError::new_err(e))?;
        Ok((rx, ry, rz))
    }

    #[pyo3(signature = (m_nodal_f64, n_modes, max_iter=18, tol=1e-6))]
    fn solve_modes_subspace<'py>(
        &self,
        py: Python<'py>,
        m_nodal_f64: PyBuffer<f64>,
        n_modes: usize,
        max_iter: usize,
        tol: f64,
    ) -> PyResult<(Vec<f64>, Vec<f64>, Bound<'py, PyBytes>, usize, f64)> {
        let m_nodal = m_nodal_f64.to_vec(py)?;
        let (periods, freqs, modes_f32, n_iters, modes_sec) = self
            .inner
            .solve_modes_subspace(&m_nodal, n_modes, max_iter, tol)
            .map_err(|e| PyRuntimeError::new_err(e))?;
        let raw = unsafe {
            std::slice::from_raw_parts(modes_f32.as_ptr() as *const u8, modes_f32.len() * 4)
        };
        Ok((periods, freqs, PyBytes::new(py, raw), n_iters, modes_sec))
    }

    #[pyo3(signature = (m_nodal_f64, n_modes))]
    fn solve_modes_ritz<'py>(
        &self,
        py: Python<'py>,
        m_nodal_f64: PyBuffer<f64>,
        n_modes: usize,
    ) -> PyResult<(Vec<f64>, Vec<f64>, Bound<'py, PyBytes>, Vec<f64>, Vec<f64>, Vec<f64>, usize, f64)> {
        let m_nodal = m_nodal_f64.to_vec(py)?;
        let (periods, freqs, modes_f32, em_x, em_y, em_rz, n_steps, modes_sec) = self
            .inner
            .solve_modes_ritz(&m_nodal, n_modes)
            .map_err(|e| PyRuntimeError::new_err(e))?;
        let raw = unsafe {
            std::slice::from_raw_parts(modes_f32.as_ptr() as *const u8, modes_f32.len() * 4)
        };
        Ok((periods, freqs, PyBytes::new(py, raw), em_x, em_y, em_rz, n_steps, modes_sec))
    }

    fn effective_mass_ratios(
        &self,
        py: Python<'_>,
        m_nodal_f64: PyBuffer<f64>,
        modes_f32_buf: PyBuffer<f32>,
        n_modes: usize,
    ) -> PyResult<(Vec<f64>, Vec<f64>, Vec<f64>)> {
        let m_nodal = m_nodal_f64.to_vec(py)?;
        let modes_f32 = modes_f32_buf.to_vec(py)?;
        self.inner
            .effective_mass_ratios_f32(&m_nodal, &modes_f32, n_modes)
            .map_err(|e| PyRuntimeError::new_err(e))
    }
}

#[pymodule]
fn framelab_fe_rs(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<FeSystem>()?;
    Ok(())
}
