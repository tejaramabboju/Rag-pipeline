build-Ingestion:
	python -m pip install -r requirements-worker.txt -t "$(ARTIFACTS_DIR)"
	cp lambda_handler.py processor.py state_manager.py vector_store.py "$(ARTIFACTS_DIR)/"
