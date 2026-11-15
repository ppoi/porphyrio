'use strict';

const buttonStyle = [
  "padding: 2px 16px",
  "font-size: 16px",
  "font-family: Roboto",
  "border-radius: 8px",
  "border-style: none"
].join(';');

const style = `.porphyrio {
  position: fixed;
  top: 0px;
  width: 100%;
  height: 40px;
  background-color: #00000000;
}
.porphyrio:hover {
  background-color: #0000006F;
}
.porphyrio .controls {
  display: none;
  text-align: center;
}
.porphyrio:hover .controls {
  display: block;
}
.porphyrio .controls {
  button {
    padding: 2px 16px;
    font-size: 16px;
    font-family: Roboto;
    border-radius: 8px;
    border-style: none;
    margin: 8px;
    color: #292A60;
    background-color: #C0C1FF;
  }
  button:hover {
    background-color: #E1E0FF;
  }
  button:active {
    /* background-color: #A0A3FE; */
    box-shadow: 2px 2px 5px #A0A3FE;
  }
  button.clicked {
    background-color: #CC9EB8;
  }
}
`;

const addSaveButton = ()=>{
  const styleElement = document.createElement('style');
  styleElement.textContent = style;
  document.head.append(styleElement);

  const container = document.createElement('div');
  container.classList.add('porphyrio');

  const controls = container.appendChild(document.createElement('div'));
  controls.classList.add('controls');

  const checkbox = controls.appendChild(document.createElement('input'));
  checkbox.setAttribute('type', 'checkbox');
  checkbox.checked = true;

  const saveButton = controls.appendChild(document.createElement('button'));
  saveButton.setAttribute('type', 'button');
  saveButton.textContent = 'SAVE';
  saveButton.addEventListener('click', (ev)=>{
    ev.preventDefault();

    const classList = saveButton.classList;
    if(!classList.contains('clicked')) {
      saveButton.classList.add('clicked')
    };

    const img = document.querySelector('img');
    const imageUrl = img.getAttribute('src');
    chrome.runtime.sendMessage({
      imageUrl: imageUrl,
      closeTab: checkbox.checked
    });
  });

  const closeButton = controls.appendChild(document.createElement('button'));
  closeButton.setAttribute('type', 'button');
  closeButton.textContent = 'CLOSE';
  closeButton.addEventListener('click', (ev)=>{
    window.close();
  });

  document.body.append(container);
}

addSaveButton();