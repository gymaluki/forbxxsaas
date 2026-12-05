import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Publicado em /fornecedor do Forboox (pasta fornecedor/ na raiz do projeto).
export default defineConfig({
  base: '/fornecedor/',
  plugins: [react()],
  build: { outDir: '../fornecedor', emptyOutDir: true },
});
