import { useState, type ComponentProps } from 'react';
import { Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { Input } from './ui/input';
import { Button } from './ui/button';
export function PasswordInput(props: ComponentProps<'input'>) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="input-icon-wrap">
      <LockKeyhole aria-hidden="true" className="field-icon" />
      <Input {...props} type={visible ? 'text' : 'password'} className="pl-11 pr-12" />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="absolute right-1 top-0.5 size-11 text-muted-foreground hover:bg-transparent"
        aria-label={visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
        aria-pressed={visible}
        onClick={() => setVisible(!visible)}
      >
        {visible ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}
