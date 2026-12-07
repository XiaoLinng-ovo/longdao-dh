import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FissionScriptTable } from './FissionScriptTable';

describe('caption content separation',()=>{
  it('displays timing independently and retains production notes outside caption text',()=>{
    const {container}=render(<FissionScriptTable rows={[{id:'shot-1',voiceover:'原始口播',subtitle:'9—13秒：2. 独立包装\n来源标签：用户提供的商品卖点'}]} />);
    expect(screen.getByText('独立包装')).toBeInTheDocument();
    expect(screen.getByText('9 - 13 秒')).toBeInTheDocument();
    expect(screen.getByText('制作备注（不上屏）')).toBeInTheDocument();
    expect(container.querySelector('.fission-script-subtitle')).not.toHaveTextContent('来源标签');
    expect(screen.getByText('来源标签：用户提供的商品卖点')).toBeInTheDocument();
  });
  it('preserves ordinary subtitles and product numbers',()=>{
    render(<FissionScriptTable rows={[{id:'shot-1',subtitle:'7A级，独立包装'}]} />);
    expect(screen.getByText('7A级，独立包装')).toBeInTheDocument();
    expect(screen.queryByText('制作备注（不上屏）')).not.toBeInTheDocument();
  });
});
